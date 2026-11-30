"""Create a dark, road-focused navigation map from the aligned map image."""

import cv2
import numpy as np
from pathlib import Path

source = cv2.imread("src/assets/map-game-navigation.jpg")
terrain = cv2.imread("map-terrain-aligned.jpg")
if source is None or terrain is None:
    raise SystemExit("Run inspect-map-tiles.py first")

hsv = cv2.cvtColor(source, cv2.COLOR_BGR2HSV)
gray = cv2.cvtColor(source, cv2.COLOR_BGR2GRAY)
terrain_gray = cv2.cvtColor(terrain, cv2.COLOR_BGR2GRAY)
bright = cv2.morphologyEx(
    gray, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19))
)
white_roads = (
    (hsv[:, :, 1] < 85)
    & (gray > 110)
    & (bright > 17)
    & (gray.astype(np.int16) - terrain_gray.astype(np.int16) > 25)
)
road_strength = np.where(white_roads, np.clip(bright * 3.0, 0, 235), 0).astype(np.uint8)
road_strength = cv2.morphologyEx(
    road_strength, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
)
road_strength = cv2.dilate(
    road_strength, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
)
road_strength = cv2.GaussianBlur(road_strength, (3, 3), 0.45)
road_strength = np.maximum(road_strength, 11)
road_map = cv2.merge((road_strength, road_strength, road_strength))
cv2.imwrite("src/assets/map-roads.jpg", road_map, [cv2.IMWRITE_JPEG_QUALITY, 92])
cv2.imwrite(
    "src/assets/map-roads-nav.jpg",
    cv2.resize(road_map, (2048, 2048)),
    [cv2.IMWRITE_JPEG_QUALITY, 84],
)
Path("map-terrain-aligned.jpg").unlink()
