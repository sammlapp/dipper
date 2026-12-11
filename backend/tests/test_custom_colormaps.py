"""Custom spectrogram colormaps: endpoints and their use by the grid view's image renderer."""

import unittest

import numpy as np

from app import spec_to_image
from custom_colormaps import CUSTOM_COLORMAPS, get_custom_colormap


class CustomColormapTest(unittest.TestCase):
    def test_unknown_name_is_not_custom(self):
        self.assertIsNone(get_custom_colormap("viridis"))

    def test_endpoints_are_first_and_last_stop(self):
        for name, stops in CUSTOM_COLORMAPS.items():
            cmap = get_custom_colormap(name)
            first = tuple(int(stops[0][i : i + 2], 16) for i in (1, 3, 5))
            last = tuple(int(stops[-1][i : i + 2], 16) for i in (1, 3, 5))
            self.assertEqual(tuple(round(c * 255) for c in cmap(0.0)[:3]), first, name)
            self.assertEqual(tuple(round(c * 255) for c in cmap(1.0)[:3]), last, name)

    def test_spec_to_image_uses_custom_colormap(self):
        spec = np.array([[-110.0], [-30.0]])  # quiet, loud (flipped: loud on top)
        img = spec_to_image(spec, range=[-110, -30], colormap="night_mist", channels=3)
        self.assertEqual(img.shape, (2, 1, 3))
        self.assertEqual(tuple(img[1, 0]), (0x10, 0x12, 0x1A))
        self.assertEqual(tuple(img[0, 0]), (0xE6, 0xEB, 0xF2))


if __name__ == "__main__":
    unittest.main()
