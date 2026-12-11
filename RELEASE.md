# Release Guide

This document describes how to create releases for Dipper using the automated GitHub Actions workflows.

## Download Page

Releases are published at: **https://sammlapp.github.io/dipper/**

The page auto-fetches the latest GitHub Release assets and shows per-platform download buttons.
It updates automatically whenever a release is published.

---

## Quick Start

### Step 1 — Bump the version

```bash
cd frontend
npm run version-bump 0.0.13   # updates package.json, Cargo.toml, tauri.conf.json
cd src-tauri && cargo check   # updates Cargo.lock
cd ../..
git add -A && git commit -m "bump version to 0.0.13"
git push origin main
```

### Step 2 — Tag and push

```bash
# Triggers build-full.yml (~50-90 min) — tag format: vX.Y.Z (no suffix)
git tag -a v0.0.13 -m "Release v0.0.13"
git push origin v0.0.13
```

### Step 3 — Publish the draft release

1. Go to **https://github.com/sammlapp/dipper/releases**
2. Find the draft release created by the workflow
3. Add release notes, then click **Publish release**
4. The GitHub Pages site updates automatically within ~1 minute

---

## Workflows

| Workflow | Trigger | Builds |
|---|---|---|
| `build-full.yml` | Tags matching `vX.Y.Z` (no suffix), or manual | Dipper (PyInstaller backend + Tauri app) |
| `create-release.yml` | Manual | Release from an existing build run's artifacts |
| `deploy-pages.yml` | Release published, push to `docs/`, or manual | GitHub Pages download site |

The build workflow creates a **GitHub Release** with the app installers attached when triggered by a tag. The PyInstaller backend executables are build inputs and are not attached.

---

## Build Outputs

- `Dipper-X.Y.Z-arm64.dmg` — macOS Apple Silicon
- `Dipper-X.Y.Z-x64-setup.exe` — Windows x64
- `Dipper-X.Y.Z-x64.AppImage` — Linux x64 (portable)
- `Dipper_X.Y.Z_amd64.deb` — Linux x64 (Debian/Ubuntu)
- `Dipper-X.Y.Z-1.x86_64.rpm` — Linux x64 (Fedora/RHEL/openSUSE)
- Size: ~100–200 MB app. The ML environment (about 2.5–4 GB for CPU, 6.5–9.5 GB with GPU support) is installed by the app on first use

---

## Supported Platforms

| Platform | Architecture | Format |
|---|---|---|
| macOS | Apple Silicon (arm64) | DMG |
| Windows | x64 | NSIS Installer (EXE) |
| Linux | x64 | deb, rpm, AppImage |

---

## Windows Code Signing

Windows builds are signed with Azure Artifact Signing:

- **Version tag builds:** always signed. If signing fails, the build fails and no release is created.
- **Manual builds:** signed only if **Sign the Windows build with Azure Artifact Signing** is ticked in the **Run workflow** dialog. This uses the monthly signature quota (about 9 per build), so leave it off for test builds. A manual run on a version tag is always signed, because it creates a release.

`scripts/setup-windows-signing.ps1` installs Microsoft's signing client on the runner and gives `tauri build` a config overlay with a `signCommand`. Tauri then signs the app, the backend executable, the NSIS plugins, the uninstaller and the installer, and the workflow checks the signatures. Local builds are unsigned.

Macs are signed separately with the Apple secrets. Version tag builds always sign and notarize. Manual builds do too unless **Sign and notarize the macOS build** is unticked in the **Run workflow** dialog (use this when the Apple certificate or developer membership has lapsed): the app is then ad-hoc signed and not notarized, so users get a Gatekeeper warning (right-click > Open, or `xattr -cr /Applications/Dipper.app`).

### One-time setup

1. In the Azure portal, under the Artifact Signing account, note the account name, the endpoint for its region (e.g. `https://eus.codesigning.azure.net`), and create a **Public Trust** certificate profile.
2. In Microsoft Entra ID, create an App Registration and a client secret for it.
3. On the Artifact Signing account, use **Access control (IAM)** to give the App Registration the **Artifact Signing Certificate Profile Signer** role.
4. In GitHub, go to **Settings → Secrets and variables → Actions** and add:

| Type | Name | Value |
|---|---|---|
| Secret | `AZURE_CLIENT_ID` | App Registration's Application (client) ID |
| Secret | `AZURE_TENANT_ID` | Directory (tenant) ID |
| Secret | `AZURE_CLIENT_SECRET` | The client secret's **Value** |
| Variable | `AZURE_SIGNING_ENDPOINT` | Account endpoint |
| Variable | `AZURE_SIGNING_ACCOUNT` | Account name |
| Variable | `AZURE_SIGNING_CERTIFICATE_PROFILE` | Certificate profile name |

Client secrets expire (24 months at most), so note the date; signed builds fail once it passes. A client secret is used instead of GitHub OIDC because signing happens late in a long build step, after the short-lived OIDC token used by `azure/login` may have expired.

---

## Version Numbers

Three files must stay in sync — `npm run version-bump` handles all three:

1. `frontend/package.json`
2. `frontend/src-tauri/Cargo.toml`
3. `frontend/src-tauri/tauri.conf.json`

Follow semantic versioning (`MAJOR.MINOR.PATCH`):
- `v0.0.X` — bug fixes / minor improvements
- `v0.X.0` — new features (backwards compatible)
- `vX.0.0` — breaking changes

Pre-releases: `v0.0.13-alpha`, `v0.0.13-beta`, `v0.0.13-rc1`

---

## GitHub Pages Setup (one-time)

The download site lives in `docs/` and deploys via the `deploy-pages.yml` workflow.

To enable it the first time:
1. Go to **Settings → Pages** in the GitHub repo
2. Under **Source**, select **GitHub Actions**
3. Save — the site will be live at `https://sammlapp.github.io/dipper/` after the next deploy

---

## Manual Workflow Trigger

To rebuild without creating a new tag:
1. **Actions** tab → select workflow
2. Click **Run workflow** → select branch → tick the signing box if the Windows build should be signed (see [Windows Code Signing](#windows-code-signing)) → **Run workflow**

---

## Troubleshooting

**PyInstaller build fails**
```bash
cd backend && uv run --isolated --no-project python build_pyinstaller.py   # reproduce locally, fix, commit, retag
```

**Tauri build fails**
- Check that PyInstaller artifact was produced in the prior job
- Check `frontend/src-tauri/tauri.conf.json` for syntax errors
```bash
cd frontend && npm run tauri:build:all   # reproduce locally
```

**Windows signing fails**
- `403 Forbidden`: the endpoint does not match the account's region, the account or profile name is wrong, or the App Registration lacks the signer role
- Authentication errors: check the three `AZURE_*` secrets and whether the client secret has expired

**Release draft not created**
- Release is only created for tag pushes starting with `v`
- Check: `git tag -l` and the Actions tab

**GitHub Pages not updating**
- Confirm Pages source is set to "GitHub Actions" (not a branch)
- Check the `deploy-pages` workflow run in the Actions tab

**macOS: "App is damaged" / Gatekeeper block**
- Right-click → Open, or: `xattr -cr /Applications/Dipper\ Review.app`

**Linux: AppImage won't launch**
```bash
chmod +x Dipper_*.AppImage && ./Dipper_*.AppImage
```

**Linux: AppImage window stays blank** (log shows `Could not create default EGL display: EGL_BAD_PARAMETER`)
- Happened on Ubuntu 26.04 with AppImages up to v0.3.0rc1; the build now removes the bundled `libwayland-*` (`scripts/strip-appimage-libs.sh`). See "Linux packages" in [DEVELOPMENT.md](DEVELOPMENT.md) for the cause and how to diagnose similar problems.
