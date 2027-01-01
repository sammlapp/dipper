"""HTTP endpoints for the open project (see project_db.py for what a project is).

Registered by BackendServer.setup_routes via `ProjectApi(...).register(router)`. The backend
owns the project database: the frontend and the inference script (running in the ML
environment) both go through these endpoints, so DuckDB's single read-write connection lives
in this process.
"""

import asyncio
import base64
import logging
from pathlib import Path

import numpy as np
from aiohttp import web

from project_db import Project, ProjectError
import label_import
import project_migrations
import recording_view
import site_metadata
import task_export
from scripts.file_selection import resolve_files_from_config
from scripts.filepath_grouping import GROUPING_FUNCS, filter_files_by_time, group_name, group_name_spans

logger = logging.getLogger(__name__)


def _error(message, status):
    return web.json_response({"error": message}, status=status)


def handle_errors(handler):
    """Turn ProjectError / missing fields into 4xx responses and anything else into a 500."""

    async def wrapped(self, request):
        try:
            return await handler(self, request)
        except (ProjectError, label_import.ImportRequestError, task_export.PackageError, recording_view.RecordingError, site_metadata.SiteMetadataError) as e:
            return _error(str(e), 400)
        except KeyError as e:
            return _error(f"Missing required field: {e}", 400)
        except Exception as e:
            logger.exception(f"Error in {handler.__name__}")
            return _error(str(e), 500)

    return wrapped


class ProjectApi:
    def __init__(self):
        self.project = None

    def register(self, router):
        router.add_post("/project/create", self.create_project)
        router.add_post("/project/open", self.open_project)
        router.add_post("/project/migrate", self.migrate_project)
        router.add_post("/project/close", self.close_project)
        router.add_get("/project/current", self.current_project)
        router.add_get("/project/dashboard", self.dashboard)
        router.add_get("/project/deployments", self.deployments)
        router.add_post("/project/description", self.set_description)
        router.add_get("/project/class-names", self.class_names)
        router.add_get("/project/species", self.species_summary)
        router.add_get("/project/species/detail", self.species_detail)
        router.add_post("/project/scores/summary", self.score_summary)
        router.add_get("/project/tasks", self.list_tasks)
        router.add_get("/project/deployment-table", self.deployment_table)
        router.add_post("/project/deployments/update", self.update_deployments)
        router.add_post("/project/deployments/export", self.export_deployment_table)
        router.add_get("/project/site-metadata", self.site_metadata_columns)
        router.add_post("/project/site-metadata/read", self.read_site_metadata)
        router.add_post("/project/site-metadata/preview", self.preview_site_metadata)
        router.add_post("/project/site-metadata/overlap", self.site_metadata_overlap)
        router.add_post("/project/site-metadata/import", self.import_site_metadata)
        router.add_post("/project/deployment-preview", self.deployment_preview)
        router.add_post("/files/time-filter-preview", self.time_filter_preview)
        router.add_post("/project/ingest/begin", self.ingest_begin)
        router.add_post("/project/ingest/batch", self.ingest_batch)
        router.add_post("/project/ingest/commit", self.ingest_commit)
        router.add_post("/project/tasks/create", self.create_task)
        router.add_post("/project/tasks/preview", self.preview_task)
        router.add_post("/project/tasks/load", self.load_task)
        router.add_post("/project/tasks/rename", self.rename_task)
        router.add_post("/project/tasks/remove", self.remove_task)
        router.add_post("/project/tasks/settings", self.task_settings)
        router.add_post("/project/tasks/export", self.export_task)
        router.add_post("/project/annotations/export", self.export_annotations)
        router.add_post("/project/detection-history/summary", self.detection_history_summary)
        router.add_post("/project/detection-history/export", self.export_detection_history)
        router.add_post("/project/annotations/import", self.import_annotations)
        router.add_post("/project/annotations/import-table/columns", self.annotation_table_columns)
        router.add_post("/project/annotations/import-table/preview", self.preview_annotation_import)
        router.add_post("/project/annotations/import-table", self.import_annotation_table)
        router.add_post("/project/scores/import/describe", self.describe_score_source)
        router.add_post("/project/scores/import/preview", self.preview_score_import)
        router.add_post("/project/scores/import", self.import_scores)
        router.add_post("/package/load", self.load_package)
        router.add_post("/project/annotations/set", self.set_annotations)
        router.add_post("/project/comments/set", self.set_comments)
        router.add_post("/project/recordings/list", self.list_recordings)
        router.add_post("/project/recordings/events", self.recording_events)
        router.add_post("/project/recordings/annotation", self.save_event_annotation)
        router.add_post("/project/recordings/annotation/delete", self.delete_event_annotation)
        router.add_get("/project/recordings/spectrogram", self.spectrogram_tile)
        router.add_get("/project/recordings/audio", self.audio_segment)

    def _require_project(self):
        if self.project is None:
            raise ProjectError("No project is open: create or open a project in the Project tab")
        return self.project

    async def _replace_project(self, opener):
        """Open a project with `opener` (sync callable), closing the current one first."""
        if self.project is not None:
            await self.close_current()
        loop = asyncio.get_running_loop()
        self.project = await loop.run_in_executor(None, opener)

    async def close_current(self):
        project, self.project = self.project, None
        if project is not None:
            await asyncio.get_running_loop().run_in_executor(None, project.close)

    def _summary(self):
        project = self._require_project()
        return {
            "name": project.config["name"],
            "folder": str(project.folder),
            "model_config": project.config["model_config"],
            "class_labels": project.config["class_labels"],
        }

    # ------------------------------------------------------------------ project
    @handle_errors
    async def create_project(self, request):
        data = await request.json()
        name = data["name"].strip()
        if not name or name in (".", "..") or any(sep in name for sep in "/\\"):
            raise ProjectError(
                "The project name becomes the name of its folder: it cannot be empty "
                "or contain / or \\"
            )
        folder = Path(data["parent_folder"]) / name
        await self._replace_project(
            lambda: Project.create(folder, name, data["model_config"], data["class_labels"])
        )
        return web.json_response(self._summary())

    @handle_errors
    async def open_project(self, request):
        """Open a project. One made by an older Dipper is not opened: the response is 409 with
        `needs_migration` and what migrating it would do (`project_migrations.describe`), and
        the project that is open stays open. `POST /project/migrate` then updates it."""
        data = await request.json()
        loop = asyncio.get_running_loop()
        migration = await loop.run_in_executor(None, self._migration_needed, data["folder"])
        if migration is not None:
            return web.json_response(
                {"error": f"The project in {data['folder']} was made by an older Dipper and must be updated first",
                 "needs_migration": True, "folder": data["folder"], **migration},
                status=409,
            )
        await self._replace_project(lambda: Project.open(data["folder"]))
        return web.json_response(self._summary())

    def _migration_needed(self, folder):
        """`project_migrations.describe(folder)`, or None if it is up to date or is the open project
        (which is then up to date, since it is open)."""
        if self.project is not None and Path(folder).resolve() == self.project.folder.resolve():
            return None
        return project_migrations.describe(folder)

    @handle_errors
    async def migrate_project(self, request):
        """Body: folder. Brings the project up to the current format and opens it."""
        data = await request.json()
        await self.close_current()  # also releases the database lock if it is the open project
        loop = asyncio.get_running_loop()
        steps = await loop.run_in_executor(None, project_migrations.migrate, data["folder"])
        await self._replace_project(lambda: Project.open(data["folder"]))
        return web.json_response({**self._summary(), "migration": steps})

    @handle_errors
    async def close_project(self, request):
        await self.close_current()
        return web.json_response({"status": "closed"})

    @handle_errors
    async def current_project(self, request):
        if self.project is None:
            return web.json_response({"project": None})
        return web.json_response({"project": self._summary()})

    @handle_errors
    async def dashboard(self, request):
        project = self._require_project()
        return web.json_response(await project.run(project.dashboard, request.query["user_id"]))

    @handle_errors
    async def list_tasks(self, request):
        project = self._require_project()
        return web.json_response({"tasks": await project.run(project.list_tasks, request.query["user_id"])})

    # ------------------------------------------------------------------ site metadata
    @handle_errors
    async def deployment_table(self, request):
        project = self._require_project()
        return web.json_response(await project.run(project.deployment_table))

    @handle_errors
    async def export_deployment_table(self, request):
        """Body: output_path (the CSV to write)."""
        project = self._require_project()
        body = await request.json()
        return web.json_response(await project.run(project.export_deployment_table, body["output_path"]))

    @handle_errors
    async def update_deployments(self, request):
        project = self._require_project()
        body = await request.json()
        return web.json_response(await project.run(project.update_deployments, body["changes"]))

    @handle_errors
    async def site_metadata_columns(self, request):
        project = self._require_project()
        return web.json_response({"columns": await project.run(project.site_columns)})

    @handle_errors
    async def read_site_metadata(self, request):
        project = self._require_project()
        body = await request.json()
        return web.json_response(await project.run(project.read_site_metadata, body["csv_path"]))

    @handle_errors
    async def preview_site_metadata(self, request):
        project = self._require_project()
        body = await request.json()
        return web.json_response(
            await project.run(project.preview_site_metadata, body["csv_path"], body["name_column"])
        )

    @handle_errors
    async def site_metadata_overlap(self, request):
        project = self._require_project()
        body = await request.json()
        return web.json_response(
            await project.run(
                project.site_metadata_overlap,
                body["csv_path"], body["name_column"], body["latitude_column"], body["longitude_column"], body["columns"],
            )
        )

    @handle_errors
    async def import_site_metadata(self, request):
        project = self._require_project()
        body = await request.json()
        return web.json_response(
            await project.run(
                project.import_site_metadata,
                body["csv_path"], body["name_column"], body["latitude_column"],
                body["longitude_column"], body["columns"], body["create_missing"], body["on_overlap"],
            )
        )

    # ------------------------------------------------------------------ deployments
    @handle_errors
    async def set_description(self, request):
        project = self._require_project()
        data = await request.json()
        await project.run(project.set_description, data["description"])
        return web.json_response({"status": "ok"})

    @handle_errors
    async def class_names(self, request):
        project = self._require_project()
        return web.json_response({"names": await project.run(project.class_names, request.query["name_type"])})

    @handle_errors
    async def species_summary(self, request):
        project = self._require_project()
        return web.json_response(await project.run(project.species_summary, float(request.query["threshold"])))

    @handle_errors
    async def score_summary(self, request):
        project = self._require_project()
        body = await request.json()
        return web.json_response(
            await project.run(
                project.score_summary, body["classes"], body["deployments"], body["start_date"], body["end_date"]
            )
        )

    @handle_errors
    async def species_detail(self, request):
        project = self._require_project()
        return web.json_response(
            await project.run(project.species_detail, request.query["class_name"], float(request.query["threshold"]))
        )

    @handle_errors
    async def deployments(self, request):
        project = self._require_project()
        return web.json_response({"deployments": await project.run(project.deployments)})

    @staticmethod
    async def _filter_by_time(files, time_filter):
        """`filter_files_by_time` off the event loop; an invalid filter or undated file is a request error."""
        try:
            return await asyncio.get_running_loop().run_in_executor(None, filter_files_by_time, files, time_filter)
        except ValueError as e:
            raise ProjectError(str(e)) from e

    @handle_errors
    async def deployment_preview(self, request):
        """Deployment names that a file selection and grouping option would produce.

        Body: the file selection fields of an inference config (files |
        file_globbing_patterns | file_list), `time_filter` (null or a date/time filter, see
        `filepath_grouping.TimeFilter`) and `grouping` (see GROUPING_FUNCS).
        """
        data = await request.json()
        grouping = data["grouping"]
        if grouping not in GROUPING_FUNCS:
            raise ProjectError(f"Unknown grouping '{grouping}'; options: {sorted(GROUPING_FUNCS)}")
        project = self._require_project()
        loop = asyncio.get_running_loop()
        files = await loop.run_in_executor(None, resolve_files_from_config, data, logger)
        files = await self._filter_by_time(files, data["time_filter"])
        if not files:
            raise ProjectError("No audio files match the date/time filter")
        names = sorted({group_name(f, grouping) for f in files})
        project_names = set(await project.run(project.deployment_names))
        example = min(files)
        return web.json_response(
            {
                "example": {
                    "path": example,
                    "name": group_name(example, grouping),
                    "spans": group_name_spans(example, grouping),
                },
                "n_files": len(files),
                "n_deployments": len(names),
                "n_existing": sum(n in project_names for n in names),
                "n_project_deployments": len(project_names),
                "first": names[0],
                "last": names[-1],
            }
        )

    @handle_errors
    async def time_filter_preview(self, request):
        """How many of the selected files pass a date/time filter.

        Body: the file selection fields of an inference config (files | file_globbing_patterns |
        file_list) and `time_filter` (a date/time filter, see `filepath_grouping.TimeFilter`).
        """
        data = await request.json()
        if data["time_filter"] is None:
            raise ProjectError("time_filter is required")
        loop = asyncio.get_running_loop()
        files = await loop.run_in_executor(None, resolve_files_from_config, data, logger)
        selected = await self._filter_by_time(files, data["time_filter"])
        return web.json_response(
            {
                "n_files": len(files),
                "n_selected": len(selected),
                "first_selected": selected[0] if selected else None,
            }
        )

    # ------------------------------------------------------------------ score ingest
    @handle_errors
    async def ingest_begin(self, request):
        data = await request.json()
        project = self._require_project()
        return web.json_response(
            await project.run(
                project.begin_ingest,
                data["deployment_name"],
                data["latitude"],
                data["longitude"],
            )
        )

    @handle_errors
    async def ingest_batch(self, request):
        """Buffer a batch of scores. `scores` is base64 of a C-ordered float16 (n_clips, n_classes) array."""
        data = await request.json()
        project = self._require_project()
        n_classes = len(project.config["class_labels"])
        flat = np.frombuffer(base64.b64decode(data["scores"]), dtype=np.float16)
        if flat.size % n_classes != 0:
            raise ProjectError(
                f"Score payload has {flat.size} values, not a multiple of the {n_classes} project classes"
            )
        await project.run(
            project.ingest_batch,
            data["deployment_id"],
            data["files"],
            data["start_times"],
            data["end_times"],
            flat.reshape(-1, n_classes),
        )
        return web.json_response({"status": "buffered"})

    @handle_errors
    async def ingest_commit(self, request):
        data = await request.json()
        project = self._require_project()
        written = await project.run(project.commit_ingest, data["deployment_id"])
        return web.json_response({"windows_written": written})

    # ------------------------------------------------------------------ annotation tasks
    @handle_errors
    async def create_task(self, request):
        data = await request.json()
        project = self._require_project()
        return web.json_response(await project.run(project.create_annotation_task, data["spec"]))

    @handle_errors
    async def preview_task(self, request):
        """Body: spec (as for /project/tasks/create). Counts of what the task would hold; nothing is written."""
        data = await request.json()
        project = self._require_project()
        return web.json_response(await project.run(project.preview_annotation_task, data["spec"]))

    @handle_errors
    async def load_task(self, request):
        data = await request.json()
        project = self._require_project()
        result = await project.run(project.load_task, data["task_path"], data["user_id"])
        return web.json_response(result)

    @handle_errors
    async def rename_task(self, request):
        """Body: task_path, name. Changes the displayed name only; the task id stays."""
        data = await request.json()
        project = self._require_project()
        return web.json_response(await project.run(project.rename_annotation_task, data["task_path"], data["name"]))

    @handle_errors
    async def task_settings(self, request):
        project = self._require_project()
        body = await request.json()
        return web.json_response(await project.run(project.task_settings, body["task_path"]))

    @handle_errors
    async def remove_task(self, request):
        """Body: task_path. Deletes the task, not its annotations."""
        data = await request.json()
        project = self._require_project()
        return web.json_response(await project.run(project.remove_annotation_task, data["task_path"]))

    @handle_errors
    async def export_task(self, request):
        """Body: task_path, output_dir, padding (seconds of audio either side of each clip), name_type (the class name type the reviewer sees first, or null for the class labels)."""
        data = await request.json()
        project = self._require_project()
        result = await project.run(
            project.export_annotation_task, data["task_path"], data["output_dir"], data["padding"], data["name_type"]
        )
        return web.json_response(result)

    @handle_errors
    async def export_annotations(self, request):
        """Body: output_path (the CSV to write), task_path (the annotation task to export, or null for the whole project)."""
        data = await request.json()
        project = self._require_project()
        return web.json_response(await project.run(project.export_annotations, data["output_path"], data["task_path"]))

    @handle_errors
    async def detection_history_summary(self, request):
        """Body: task_path. What the task's detection histories hold: counts per species and the task's bins by state."""
        data = await request.json()
        project = self._require_project()
        return web.json_response(await project.run(project.detection_history_summary, data["task_path"]))

    @handle_errors
    async def export_detection_history(self, request):
        """Body: task_path, output_dir (the folder for the CSVs), species (names of the task's species to export)."""
        data = await request.json()
        project = self._require_project()
        return web.json_response(
            await project.run(project.export_detection_history, data["task_path"], data["output_dir"], data["species"])
        )

    @handle_errors
    async def import_annotations(self, request):
        """Body: labels_path (annotations.csv of a reviewed package), user_id (the reviewer)."""
        data = await request.json()
        project = self._require_project()
        return web.json_response(
            await project.run(project.import_annotations, data["labels_path"], data["user_id"])
        )

    @handle_errors
    async def annotation_table_columns(self, request):
        """Body: labels_path. An annotation table's columns, size and first file, for mapping them in the form."""
        data = await request.json()
        loop = asyncio.get_running_loop()
        return web.json_response(await loop.run_in_executor(None, label_import.describe_table, data["labels_path"]))

    @handle_errors
    async def preview_annotation_import(self, request):
        """Body: an annotation import spec (label_import.AnnotationImportSpec). Writes nothing."""
        project = self._require_project()
        return web.json_response(await project.run(project.preview_annotation_import, await request.json()))

    @handle_errors
    async def import_annotation_table(self, request):
        """Body: an annotation import spec (label_import.AnnotationImportSpec)."""
        project = self._require_project()
        return web.json_response(await project.run(project.import_annotation_table, await request.json()))

    @handle_errors
    async def describe_score_source(self, request):
        """Body: source_kind, source_path. What a score or annotation source holds."""
        project = self._require_project()
        return web.json_response(await project.run(project.describe_score_source, await request.json()))

    @handle_errors
    async def preview_score_import(self, request):
        """Body: a score import spec (score_import.ScoreImportSpec). Writes nothing."""
        project = self._require_project()
        return web.json_response(await project.run(project.preview_score_import, await request.json()))

    @handle_errors
    async def import_scores(self, request):
        """Body: a score import spec (score_import.ScoreImportSpec): scores or annotations from a project, or scores from a table."""
        project = self._require_project()
        return web.json_response(await project.run(project.import_scores, await request.json()))

    @handle_errors
    async def load_package(self, request):
        """Open an exported task package for review. Needs no open project."""
        data = await request.json()
        loop = asyncio.get_running_loop()
        return web.json_response(await loop.run_in_executor(None, task_export.load_package, data["task_path"]))

    @handle_errors
    async def set_annotations(self, request):
        data = await request.json()
        project = self._require_project()
        await project.run(project.set_annotations, data["user_id"], data["task_id"], data["items"])
        return web.json_response({"status": "saved", "n": len(data["items"])})

    @handle_errors
    async def set_comments(self, request):
        data = await request.json()
        project = self._require_project()
        await project.run(project.set_comments, data["user_id"], data["task_id"], data["items"])
        return web.json_response({"status": "saved", "n": len(data["items"])})

    # ------------------------------------------------------------------ recordings (review workspace)
    @handle_errors
    async def list_recordings(self, request):
        """Body: user_id, deployment_id (or null for all), offset, limit. Recordings with clips in any annotation task."""
        data = await request.json()
        project = self._require_project()
        result = await project.run(
            project.list_recordings, data["user_id"], data["deployment_id"], data["offset"], data["limit"]
        )
        return web.json_response(result)

    @handle_errors
    async def recording_events(self, request):
        """Body: recording_id, user_id, task_path (the annotation task being reviewed, or null)."""
        data = await request.json()
        project = self._require_project()
        return web.json_response(
            await project.run(project.recording_events, data["recording_id"], data["user_id"], data["task_path"])
        )

    @handle_errors
    async def save_event_annotation(self, request):
        """Body: user_id, recording_id, item (see Project.save_annotation). Returns the annotation id."""
        data = await request.json()
        project = self._require_project()
        annotation_id = await project.run(project.save_annotation, data["user_id"], data["recording_id"], data["item"])
        return web.json_response({"annotation_id": annotation_id})

    @handle_errors
    async def delete_event_annotation(self, request):
        """Body: user_id, recording_id, annotation_id, drawn (true for an event the reviewer drew)."""
        data = await request.json()
        project = self._require_project()
        await project.run(
            project.delete_annotation, data["user_id"], data["recording_id"], data["annotation_id"], data["drawn"]
        )
        return web.json_response({"status": "deleted"})

    async def _recording_path(self, request):
        project = self._require_project()
        return await project.run(project.recording_filename, int(request.query["recording_id"]))

    @handle_errors
    async def spectrogram_tile(self, request):
        """Query: recording_id, tile, window_size. Binary: see recording_view.spectrogram_tile."""
        path = await self._recording_path(request)
        tile, window_size = int(request.query["tile"]), int(request.query["window_size"])
        loop = asyncio.get_running_loop()
        body = await loop.run_in_executor(None, recording_view.spectrogram_tile, path, tile, window_size)
        return web.Response(body=body, content_type="application/octet-stream")

    @handle_errors
    async def audio_segment(self, request):
        """Query: recording_id, start, end (seconds). A 16-bit WAV."""
        path = await self._recording_path(request)
        start, end = float(request.query["start"]), float(request.query["end"])
        loop = asyncio.get_running_loop()
        body = await loop.run_in_executor(None, recording_view.audio_segment, path, start, end)
        return web.Response(body=body, content_type="audio/wav")
