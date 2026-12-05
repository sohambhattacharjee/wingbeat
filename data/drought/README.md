# Great Plains drought replay

The replay covers every date from April 1 through October 31, 2012, across an 80 × 72 grid between 111°W and 88°W and 33°N and 49°N. Cells span roughly 24 × 25 kilometres near the centre of the view. Modeled statistics are means across grid cells in the outlined region. Weather coverage gaps remain blank.

## Historical inputs

| Layer | Source | Processing |
| --- | --- | --- |
| Precipitation and temperature | [gridMET](https://www.climatologylab.org/gridmet.html), Abatzoglou, J.T. ([DOI](https://doi.org/10.1002/joc.3413)). Public-domain dedication. | Daily 2012 precipitation and minimum and maximum air temperature. Averaged onto the display grid. Rain is rounded to 0.1 mm and temperature to 1 °C. |
| Drought coverage | [U.S. Drought Monitor archived GIS data](https://droughtmonitor.unl.edu/DmData/GISData.aspx). | Sixteen reports at two-week intervals. Polygon classes are rasterized to the map grid. The map uses the latest included report on or before the selected date. |
| Terrain and labels | [Natural Earth physical vectors](https://www.naturalearthdata.com/downloads/50m-physical-vectors/), [state boundaries](https://www.naturalearthdata.com/downloads/50m-cultural-vectors/50m-admin-1-states-provinces/), [1:10m populated places](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/), and [shaded relief](https://www.naturalearthdata.com/downloads/50m-shaded-relief/50m-shaded-relief-basic/). Public domain. | Cropped shaded relief, relevant vector paths, and selected city labels are embedded for offline use. |

The U.S. Drought Monitor is jointly produced by the National Drought Mitigation Center at the University of Nebraska-Lincoln, the U.S. Department of Agriculture, the National Oceanic and Atmospheric Administration and NASA. Data courtesy of NDMC, via [droughtmonitor.unl.edu](https://droughtmonitor.unl.edu/).

## Model

Each cell starts with a 140 mm root-zone bucket containing 90 mm of water. A simplified daily water balance adds rain, caps storage, and subtracts drainage and temperature-driven evaporation. Vegetation moves toward a target set by temperature and soil water with separate growth and decline rates. The vegetation index is a modeled 0–100 score. The first few weeks give initial conditions time to settle. The model uses uniform soil and vegetation parameters across cells, and its outputs are illustrative.

A fork swaps two equal consecutive precipitation windows after the selected date inside 105°W–93°W and 34°N–47°N. The default August 8 fork exchanges August 9–22 with August 23–September 5. Per-cell rainfall totals over the complete window are conserved. Recorded air temperature stays tied to each original date. The archived drought reports provide an observational reference for the historical timeline. Satellite vegetation is a distinct reference available through [NOAA’s MODIS archive browser](https://www.star.nesdis.noaa.gov/smcd/emb/vci/VH/modis_browse16daysNDVI.php). This replay has been checked for deterministic computation and mass-conserving rainfall swaps.

## Rebuild the data

Use Python with `numpy==2.0.2`, `pyshp==2.3.1`, `netCDF4==1.7.2`, and `rasterio==1.4.3`. Save these sources to a scratch directory using the listed names.

| Filename | Download |
| --- | --- |
| `gridmet-pr.nc` | [2012 gridMET precipitation](https://www.northwestknowledge.net/metdata/data/pr_2012.nc) |
| `gridmet-tmmn.nc` | [2012 gridMET minimum temperature](https://www.northwestknowledge.net/metdata/data/tmmn_2012.nc) |
| `gridmet-tmmx.nc` | [2012 gridMET maximum temperature](https://www.northwestknowledge.net/metdata/data/tmmx_2012.nc) |
| `states.zip` | [Natural Earth state lines](https://naturalearth.s3.amazonaws.com/50m_cultural/ne_50m_admin_1_states_provinces_lines.zip) |
| `rivers.zip` | [Natural Earth rivers](https://naturalearth.s3.amazonaws.com/50m_physical/ne_50m_rivers_lake_centerlines.zip) |
| `cities-detailed.zip` | [Natural Earth populated places](https://naturalearth.s3.amazonaws.com/10m_cultural/ne_10m_populated_places.zip) |
| `relief.zip` | [Natural Earth shaded relief](https://naturalearth.s3.amazonaws.com/50m_raster/SR_50M.zip) |

Save the [archived U.S. Drought Monitor shapefiles](https://droughtmonitor.unl.edu/DmData/GISData.aspx) as `monitor-YYYYMMDD.zip`. Use April 3 and 17, May 1, 15 and 29, June 12 and 26, July 10 and 24, August 7 and 21, September 4 and 18, and October 2, 16 and 30. Each archive uses the pattern shown by the [August 21 shapefile](https://droughtmonitor.unl.edu/data/shapefiles_m/USDM_20120821_M.zip).

```sh
python scripts/build_drought.py /path/to/drought-inputs data/drought
```

The script reports the grid size and SHA-256 checksums. The weather pack starts with `WBD1`, two little-endian 16-bit dimensions, and a little-endian 16-bit day count. Day-major, row-major cells hold little-endian unsigned 16-bit rainfall in tenths of a millimetre and two signed 8-bit temperatures. Temperature `-128` means no data. The drought archive holds one unsigned byte per cell for each report, with 0 for no classification and 1 through 5 for D0 through D4.

| Output | SHA-256 |
| --- | --- |
| `map-v1.json` | `a06a344323023833ad4bc81bb5f5def03c472692594497f20b30c09d66c6031a` |
| `monitor-v1.bin` | `412a0417bf6d47a1bbcccac8073029932d55f8e3cc8ea9590461d27a17d3c9d6` |
| `relief-v1.png` | `1eacb5e5ba6a0e44ffbfb273a14613c4e87553c519f248b91fa566fe64b7231d` |
| `weather-v1.bin` | `b8f5f466994f5836e8db22d2908fad5023d7cbd4634f625871f592e06c4eee7b` |
