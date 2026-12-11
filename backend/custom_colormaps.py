"""Dipper's own spectrogram colormaps, as color stops from the quietest to the loudest level.

The grid view renders spectrogram images here (`app.spec_to_image`); the focus view colors raw dB
tiles in the browser from the same stops in `frontend/src/utils/spectrogramTiles.js` (`COLORMAPS`).
Keep both lists identical. Names that are not here are matplotlib colormaps.
"""

from matplotlib.colors import LinearSegmentedColormap

CUSTOM_COLORMAPS = {
    # light themes: paper to near-black
    "paper_forest": ["#f8f7f3", "#0d1816"],
    "moss_umber": ["#f8f7f3", "#cfd8cc", "#7f9a8b", "#4a4a3a", "#17110c"],
    # dark themes: from the dark card color up to a light peak
    "night_mist": ["#10121a", "#e6ebf2"],
    "ember": ["#10121a", "#2a2640", "#7a4a52", "#c98a5e", "#f6e6c4"],
    "dusk": ["#10121a", "#1d2a4a", "#3f6b68", "#c6ac8f", "#fbf3df"],
}


def get_custom_colormap(name):
    """The matplotlib colormap for one of CUSTOM_COLORMAPS, or None for any other name."""
    stops = CUSTOM_COLORMAPS.get(name)
    return None if stops is None else LinearSegmentedColormap.from_list(name, stops, N=256)
