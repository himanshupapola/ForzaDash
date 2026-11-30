"""Inspect Forza map swatchbin tiles without changing game files."""

import io
import struct
import sys
import zipfile
import cv2
import numpy as np
from PIL import Image

ARCHIVE = (
    sys.argv[1]
    if len(sys.argv) > 1
    else r"D:\Games\Forza Horizon 6\media\UI\Textures\Data_Bound\Map_Brio_Summer.zip"
)


def dds_header(width, height, size):
    header = bytearray(128)
    header[:4] = b"DDS "
    struct.pack_into("<I", header, 4, 124)
    struct.pack_into("<I", header, 8, 0x81007)
    struct.pack_into("<I", header, 12, height)
    struct.pack_into("<I", header, 16, width)
    struct.pack_into("<I", header, 20, size)
    struct.pack_into("<I", header, 76, 32)
    struct.pack_into("<I", header, 80, 4)
    header[84:88] = b"DXT1"
    struct.pack_into("<I", header, 108, 0x1000)
    return bytes(header)


with zipfile.ZipFile(ARCHIVE) as archive:
    names = [name for name in archive.namelist() if name.startswith("3-")]
    print("Highest resolution tiles:", len(names))
    canvas = Image.new("RGB", (8192, 8192))
    for name in names:
        blob = archive.read(name)
        pixels = blob[140:]
        image = Image.open(io.BytesIO(dds_header(1024, 1024, len(pixels)) + pixels))
        image.load()
        _, x, y = name.removesuffix(".swatchbin").split("-")
        canvas.paste(image.convert("RGB"), (int(y) * 1024, int(x) * 1024))
    original = cv2.imread("src/assets/map-nav.jpg")
    sample = cv2.cvtColor(np.asarray(canvas.resize((1024, 1024))), cv2.COLOR_RGB2BGR)
    reference = cv2.resize(original, (1024, 1024))
    sift = cv2.SIFT_create(nfeatures=3000)
    source_keypoints, source_descriptors = sift.detectAndCompute(sample, None)
    reference_keypoints, reference_descriptors = sift.detectAndCompute(reference, None)
    matches = cv2.BFMatcher().knnMatch(source_descriptors, reference_descriptors, k=2)
    matches = [first for first, second in matches if first.distance < 0.7 * second.distance]
    source_points = np.float32([source_keypoints[m.queryIdx].pt for m in matches])
    reference_points = np.float32([reference_keypoints[m.trainIdx].pt for m in matches])
    transform, inliers = cv2.estimateAffinePartial2D(
        source_points, reference_points, method=cv2.RANSAC, ransacReprojThreshold=5
    )
    if transform is None or int(inliers.sum()) < 50:
        raise RuntimeError("Could not align game tiles with dashboard map")
    print("Alignment:", transform, "inliers:", int(inliers.sum()))
    transform[:, :2] *= 6144 / 8192
    transform[:, 2] *= 6
    terrain = cv2.warpAffine(
        cv2.cvtColor(np.asarray(canvas), cv2.COLOR_RGB2BGR),
        transform,
        (6144, 6144),
        flags=cv2.INTER_AREA,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(54, 75, 91),
    )
    roads = cv2.imread("src/assets/map-full.jpg")
    cv2.imwrite("map-terrain-aligned.jpg", terrain, [cv2.IMWRITE_JPEG_QUALITY, 94])
    # The existing map carries the road lines; retain bright pixels over the
    # decoded terrain so the result stays useful as a navigator.
    combined = np.maximum(terrain, roads)
    cv2.imwrite("src/assets/map-game-navigation.jpg", combined, [cv2.IMWRITE_JPEG_QUALITY, 90])
