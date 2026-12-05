"""Build the Earth scenario's versioned data pack from named source archives."""

import argparse
from io import BytesIO
import json
from pathlib import Path
from struct import pack
from zipfile import ZipFile

from netCDF4 import Dataset
import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.transform import from_bounds
from rasterio.warp import reproject
import shapefile

WIDTH, HEIGHT = 96, 64
CRS = "EPSG:4326"
BOUNDS = (-180, -90, 180, 90)
GRID = from_bounds(*BOUNDS, WIDTH, HEIGHT)
NODATA = -9999
SUPER_SAMPLE = 8


def features(path):
    with ZipFile(path) as archive:
        name = next(name for name in archive.namelist() if name.endswith(".shp"))
        with shapefile.Reader(shp=BytesIO(archive.read(name))) as reader:
            return [shape.__geo_interface__ for shape in reader.iterShapes()]


def coverage(path):
    shape = tuple(axis * SUPER_SAMPLE for axis in (HEIGHT, WIDTH))
    sampled = rasterize(
        features(path), out_shape=shape, transform=from_bounds(*BOUNDS, shape[1], shape[0]),
        dtype="uint8", fill=0, default_value=1,
    )
    return np.rint(sampled.reshape(HEIGHT, SUPER_SAMPLE, WIDTH, SUPER_SAMPLE).mean(axis=(1, 3)) * 100)


def climate(path, variable):
    with Dataset(path) as dataset:
        longitude = (np.asarray(dataset["lon"][:]) + 180) % 360 - 180
        latitude = np.asarray(dataset["lat"][:])
        x = np.argsort(longitude)
        y = np.argsort(latitude)[::-1]
        dx = np.median(np.diff(longitude[x]))
        dy = -np.median(np.diff(latitude[y]))
        source_grid = from_bounds(
            float(longitude[x[0]] - dx / 2), float(latitude[y[-1]] - dy / 2),
            float(longitude[x[-1]] + dx / 2), float(latitude[y[0]] + dy / 2),
            len(x), len(y),
        )
        variable_data = dataset[variable]
        values = variable_data[:]
        if variable_data.units == "degK":
            values = values - 273.15
        values = values.filled(NODATA)
        if values.shape != (12, len(y), len(x)):
            raise ValueError(f"Expected 12 monthly grids for {variable}, found {values.shape}.")
        months = np.full((12, HEIGHT, WIDTH), NODATA, dtype=np.float32)
        for month, values_in in enumerate(values):
            reproject(
                values_in[y][:, x], months[month], src_transform=source_grid,
                src_crs=CRS, dst_transform=GRID, dst_crs=CRS, src_nodata=NODATA,
                dst_nodata=NODATA, resampling=Resampling.average,
            )
        return months


def population(path):
    with ZipFile(path) as archive:
        name = next(name for name in archive.namelist() if name.endswith(".tif"))
        cache = path.with_suffix(".tif")
        if not cache.exists():
            with archive.open(name) as source, cache.open("wb") as output:
                while chunk := source.read(2 ** 20):
                    output.write(chunk)
    with rasterio.open(cache) as source:
        people = np.zeros((HEIGHT, WIDTH), dtype=np.float64)
        reproject(
            rasterio.band(source, 1), people, dst_transform=GRID, dst_crs=CRS,
            src_nodata=source.nodata, dst_nodata=0, resampling=Resampling.sum,
        )
        return np.rint(np.maximum(0, people))


def occurrences(path):
    groups = json.loads(path.read_text(encoding="utf-8"))
    counts = []
    for group in ("plants", "animals"):
        coverage_by_cell = np.zeros(HEIGHT * WIDTH, dtype=np.uint8)
        for species in groups[group]:
            for index, _ in species["cells"]:
                coverage_by_cell[index] += 1
        counts.append(coverage_by_cell)
    return counts


def build(sources, occurrence_sample, output):
    land = coverage(sources / "land.zip")
    lakes = coverage(sources / "lakes.zip")
    temperature = climate(sources / "temperature.nc", "air")
    rain = climate(sources / "precipitation.nc", "precip")
    precipitation = np.rint(np.maximum(0, rain.mean(axis=0)) * 10).clip(0, 255)
    people = population(sources / "population.zip")
    plants, animals = occurrences(occurrence_sample)

    # These checks catch shifted coordinates, unsupported projections, and empty inputs.
    if not 7e9 <= people.sum() <= 8.5e9:
        raise ValueError(f"Unexpected global population sum: {people.sum():,.0f}")
    if not (-30 < temperature[0, 15, 21] < 5 and 15 < temperature[6, 15, 21] < 36):
        raise ValueError("Great Plains temperature failed the seasonal sanity check.")
    if not plants.sum() or not animals.sum():
        raise ValueError("Both occurrence groups require at least one occupied cell.")

    records = bytearray(pack("<4sHH", b"WBE1", WIDTH, HEIGHT))
    for index in range(WIDTH * HEIGHT):
        y, x = divmod(index, WIDTH)
        temperatures = [-128 if value == NODATA else round(float(value)) for value in temperature[:, y, x]]
        records.extend(pack(
            "<BBBI12bBB", int(land[y, x]), int(lakes[y, x]), int(precipitation[y, x]),
            int(people[y, x]), *temperatures, int(plants[index]), int(animals[index]),
        ))
    output.write_bytes(records)
    print(f"{len(records):,} bytes; {people.sum():,.0f} people; {plants.sum():,} plant and {animals.sum():,} animal species-cell observations.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", type=Path)
    parser.add_argument("occurrence_sample", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.sources, args.occurrence_sample, args.output)
