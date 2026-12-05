"""Build the fixed 2012 climate pack and offline Great Plains map assets."""

import argparse
import calendar
from datetime import date
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from struct import pack
from zipfile import ZipFile
from zlib import compress, crc32

from netCDF4 import Dataset, num2date
import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.io import MemoryFile
from rasterio.transform import from_bounds
from rasterio.warp import reproject
from rasterio.windows import from_bounds as window_from_bounds
import shapefile

BOUNDS = (-111, 33, -88, 49)
TREATMENT = (-105, 34, -93, 47)
WIDTH, HEIGHT = 80, 72
START, END = date(2012, 4, 1), date(2012, 10, 31)
DAYS = (END - START).days + 1
CRS = "EPSG:4326"
GRID = from_bounds(*BOUNDS, WIDTH, HEIGHT)
FOCUS_CITIES = {
    "Denver", "Omaha", "Wichita", "Kansas City", "Oklahoma City",
    "Sioux Falls", "Des Moines", "Amarillo", "North Platte", "Rapid City",
    "Fargo", "Lincoln", "Topeka", "Tulsa", "Bismarck", "Pueblo", "Cheyenne",
    "Grand Island", "Salina", "Hastings", "Kearney", "Garden City", "Dodge City",
}


def weather(path, variable):
    with Dataset(path) as dataset:
        day = dataset["day"]
        dates = num2date(day[:], day.units, getattr(day, "calendar", "standard"))
        year_start = date(2012, 1, 1)
        actual_dates = [date(d.year, d.month, d.day) for d in dates]
        if len(dates) != 365 + int(calendar.isleap(2012)) or actual_dates[0] != year_start:
            raise ValueError(f"Expected daily data for 2012 in {path}.")
        start = actual_dates.index(START)
        stop = actual_dates.index(END) + 1
        lon, lat = np.asarray(dataset["lon"][:]), np.asarray(dataset["lat"][:])
        west, south, east, north = BOUNDS
        columns = np.flatnonzero((lon > west - 0.1) & (lon < east + 0.1))
        rows = np.flatnonzero((lat > south - 0.1) & (lat < north + 0.1))
        x0, x1 = columns[0], columns[-1] + 1
        y0, y1 = rows[0], rows[-1] + 1
        lon, lat = lon[x0:x1], lat[y0:y1]
        values = dataset[variable][start:stop, y0:y1, x0:x1].astype(np.float32)
        if dataset[variable].units == "K":
            values -= 273.15
        if lat[0] < lat[-1]:
            lat, values = lat[::-1], values[:, ::-1, :]
        dx = np.median(np.diff(lon)) / 2
        dy = -np.median(np.diff(lat)) / 2
        source_grid = from_bounds(lon[0] - dx, lat[-1] - dy, lon[-1] + dx, lat[0] + dy, len(lon), len(lat))
        nodata = -9_999
        result = np.full((DAYS, HEIGHT, WIDTH), nodata, dtype=np.float32)
        for index, values_for_day in enumerate(values.filled(nodata)):
            reproject(
                values_for_day, result[index], src_transform=source_grid, src_crs=CRS,
                dst_transform=GRID, dst_crs=CRS, src_nodata=nodata,
                dst_nodata=nodata, resampling=Resampling.average,
            )
        return result


def shape_records(path):
    with ZipFile(path) as archive:
        def member(suffix):
            return next(name for name in archive.namelist() if name.endswith(suffix))
        with shapefile.Reader(
            shp=BytesIO(archive.read(member(".shp"))),
            dbf=BytesIO(archive.read(member(".dbf"))), encodingErrors="replace",
        ) as reader:
            return list(reader.iterShapeRecords())


def in_view(x, y):
    west, south, east, north = BOUNDS
    return west <= x <= east and south <= y <= north


def linework(path):
    result = []
    west, south, east, north = BOUNDS
    for item in shape_records(path):
        if not item.shape.points:
            continue
        low_x, low_y, high_x, high_y = item.shape.bbox
        if low_x > east or high_x < west or low_y > north or high_y < south:
            continue
        indices = [*item.shape.parts, len(item.shape.points)]
        for a, b in zip(indices, indices[1:]):
            if b - a > 1:
                result.append([[round(x, 4), round(y, 4)] for x, y in item.shape.points[a:b]])
    return result


def cities(path):
    result = []
    for item in shape_records(path):
        name = item.record["NAMEASCII"]
        if name in FOCUS_CITIES and item.record["ADM0NAME"] == "United States of America":
            x, y = item.shape.points[0]
            if in_view(x, y):
                result.append([name, round(x, 4), round(y, 4), int(item.record["POP_MAX"]), item.record["ADM1NAME"]])
    return sorted(result, key=lambda item: -item[3])


def monitor(sources, output):
    dates = []
    grids = []
    for path in sorted(sources.glob("monitor-2012*.zip")):
        day = path.stem.removeprefix("monitor-")
        recorded = date(int(day[:4]), int(day[4:6]), int(day[6:]))
        if not START <= recorded <= END:
            continue
        records = sorted(shape_records(path), key=lambda item: item.record["DM"])
        grids.append(rasterize(
            [(item.shape.__geo_interface__, item.record["DM"] + 1) for item in records],
            out_shape=(HEIGHT, WIDTH), transform=GRID, fill=0, dtype=np.uint8,
        ))
        dates.append((recorded - START).days)
    if len(dates) != 16:
        raise ValueError(f"Expected 16 archived assessments, found {len(dates)}.")
    if max(int(grid.max()) for grid in grids) != 5:
        raise ValueError("The monitor layers did not contain the expected D4 coverage.")
    output.write_bytes(np.stack(grids).tobytes())
    return dates


def grayscale_relief(path, output):
    with ZipFile(path) as archive:
        name = next(name for name in archive.namelist() if name.endswith(".tif"))
        with MemoryFile(archive.read(name)) as memory, memory.open() as raster:
            transform = from_bounds(-180, -90, 180, 90, raster.width, raster.height)
            window = window_from_bounds(*BOUNDS, transform=transform)
            values = raster.read(1, window=window, out_shape=(480, 690), resampling=Resampling.average)
    height, width = values.shape

    def chunk(name, data):
        return pack(">I", len(data)) + name + data + pack(">I", crc32(name + data))

    pixels = b"".join(b"\0" + row.astype(np.uint8).tobytes() for row in values)
    output.write_bytes(
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0))
        + chunk(b"IDAT", compress(pixels, 9)) + chunk(b"IEND", b"")
    )


def build(sources, output):
    output.mkdir(parents=True, exist_ok=True)
    rain = weather(sources / "gridmet-pr.nc", "precipitation_amount")
    low = weather(sources / "gridmet-tmmn.nc", "air_temperature")
    high = weather(sources / "gridmet-tmmx.nc", "air_temperature")
    available = (rain != -9_999) & (low != -9_999) & (high != -9_999)
    if (not np.all(available == available[0]) or rain[available].min() < 0
            or low[available].min() < -60 or high[available].max() > 65
            or np.any((high + 0.2 < low) & available)):
        raise ValueError("Weather coverage changed between dates or grid values have invalid units.")

    data = np.empty((DAYS, HEIGHT, WIDTH), dtype=[("rain", "<u2"), ("low", "i1"), ("high", "i1")])
    data["rain"] = np.where(available, np.rint(rain * 10), 0).astype(np.uint16)
    data["low"] = np.where(available, np.rint(low), -128).astype(np.int8)
    data["high"] = np.where(available, np.rint(high), -128).astype(np.int8)
    weather_bytes = pack("<4sHHH", b"WBD1", WIDTH, HEIGHT, DAYS) + data.tobytes()
    (output / "weather-v1.bin").write_bytes(weather_bytes)

    geometry = {
        "bounds": BOUNDS, "treatment": TREATMENT, "width": WIDTH, "height": HEIGHT,
        "start": START.isoformat(), "days": DAYS,
        "monitorDates": monitor(sources, output / "monitor-v1.bin"),
        "states": linework(sources / "states.zip"), "rivers": linework(sources / "rivers.zip"),
        "cities": cities(sources / "cities-detailed.zip"),
    }
    if len(geometry["cities"]) < 10:
        raise ValueError("Expected at least ten named cities.")
    (output / "map-v1.json").write_text(json.dumps(geometry, separators=(",", ":")) + "\n", encoding="utf-8")
    grayscale_relief(sources / "relief.zip", output / "relief-v1.png")
    print(f"{DAYS} days × {WIDTH} × {HEIGHT} weather cells")
    for path in sorted(output.glob("*-v1.*")):
        print(sha256(path.read_bytes()).hexdigest(), path.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.sources, args.output)
