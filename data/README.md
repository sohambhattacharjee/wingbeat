# Earth v1 data

Wingbeat’s first Earth scenario uses a 96 × 64 longitude/latitude grid. Each cell spans 3.75° longitude and 2.8125° latitude. Individual cells have different physical areas, so the people layer reports estimated residents per cell. Tick 0 starts in March. The simulation advances through 30-tick months using monthly climate normals. The outlined Great Plains study region uses cell centers within 106°W–94°W and 32°N–49°N.

| Layer | Source and transformations |
| --- | --- |
| Land and lakes | [Natural Earth 1:50m physical vectors](https://www.naturalearthdata.com/downloads/50m-physical-vectors/), land v4.1.0 and lakes v5.0.0. Rasterized at eight times the simulation grid and aggregated to percent of each cell. The layers are public domain. The lakes layer includes major lakes and reservoirs. |
| Air temperature | [NOAA CPC GHCN–CAMS 1991–2020 monthly land-surface air temperature normals](https://psl.noaa.gov/thredds/catalog/Datasets/ghcncams/Derived/catalog.html), as provided by NOAA PSL, Boulder, Colorado, USA. Averaged onto the simulation grid, converted from kelvin to degrees Celsius, and rounded to the nearest degree. Missing values are shown as no data. |
| Rainfall | [NOAA PSL GPCP 1991–2020 monthly precipitation normals](https://psl.noaa.gov/thredds/catalog/Datasets/gpcp/catalog.html). NOAA PSL, Boulder, Colorado, USA. Regridded and averaged across the 12 months, in mm/day. The simulation uses the annual mean and mapped lake coverage to initialize a simplified food-capacity model. |
| Human population | [European Commission, Joint Research Centre, GHS-POP R2023A](https://doi.org/10.2905/2FF68A52-5B5B-4A22-8F40-C41DA8332CFE), epoch 2020, release V1.0 at 1 km. © European Union. Wingbeat reprojected and aggregated population counts to its grid and rounded estimates. Distributed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). |
| Plant and animal observations | [GBIF occurrence search](https://techdocs.gbif.org/en/openapi/v1/occurrence), CC0 records only, sampled 4 December 2026. The recipe selects nine plant and nine animal taxa and records one observation identifier per occupied taxon and cell. The pack records coverage for 159 plant species-cell combinations and 216 animal species-cell combinations. Uneven survey effort and the species selection shape the maps. Counts are sampled taxa in each cell and carry no abundance estimate. |

The human estimate is a static overlay. Plant and animal records show where selected taxa were observed. Some digital founders are seeded in Great Plains cells with sampled fauna records. The moving organisms use Wingbeat’s generic digital traits. Climate data describe the sampled period, and the intervention is a modeled temperature offset.

## Rebuild

Create a Python environment with `numpy==2.0.2`, `pyshp==2.3.1`, `netCDF4==1.7.2`, and `rasterio==1.4.3`. Save the five source archives below to a scratch directory using the listed filenames, then run:

```sh
python scripts/build_earth.py /path/to/earth-inputs data/occurrence-sample.json data/earth-v1.bin
```

The checked-in occurrence sample freezes GBIF record identifiers and coarse cell indices. `scripts/sample_occurrences.py` can query a new sample. The GBIF index may change over time, so that command may produce different records.

| Input | SHA-256 |
| --- | --- |
| [`land.zip`](https://naturalearth.s3.amazonaws.com/50m_physical/ne_50m_land.zip) | `0b8e670cf80dce9cbebe2a193bc44ba5602758c22e1fa603980553646d7ff162` |
| [`lakes.zip`](https://naturalearth.s3.amazonaws.com/50m_physical/ne_50m_lakes.zip) | `f28d42c286d96b57a17aac2cbeb432f8c65532c20063495711fbc64e24666df3` |
| [`population.zip`](https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A/GHS_POP_E2020_GLOBE_R2023A_54009_1000/V1-0/GHS_POP_E2020_GLOBE_R2023A_54009_1000_V1_0.zip) | `846c03076da12d9d998e6b9946a0774ca134ea76b0731d11483058a7f9185bbf` |
| [`temperature.nc`](https://psl.noaa.gov/thredds/fileServer/Datasets/ghcncams/Derived/air.mon.ltm.1991-2020.nc) | `a590772fd44f613d5475b4904cfec47654db799de94fe642121c6d44b12cc590` |
| [`precipitation.nc`](https://psl.noaa.gov/thredds/fileServer/Datasets/gpcp/precip.mon.ltm.1991-2020.nc) | `e72475e6687f1a6f940ce89e6645b80c241a47515b03e56d0009d3aa0cf6281c` |
| [`occurrence-sample.json`](occurrence-sample.json) | `b24458b6eb4f7d18888ca45f0d31a2eb3ab5b21856562055312c167e7ab3a839` |

The generated pack SHA-256 is `8cd9d13d6c7aa80601fa22ad2896b15478f974b7a3d183ccaac53a3b2b262e44`. The binary begins with a four-byte `WBE1` signature and unsigned little-endian 16-bit grid width and height. Each row-major cell contains unsigned 8-bit land percentage, lake percentage, precipitation in tenths of mm/day, a little-endian unsigned 32-bit population, twelve signed 8-bit monthly temperatures in calendar order, and unsigned 8-bit sampled plant and animal taxon counts. A temperature of −128 encodes missing data.
