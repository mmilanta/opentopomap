#!/usr/bin/env python3
"""
Prepare the DEM for contour generation.

Bicubic-resample the DEM (default 3x finer) so contour lines follow an
interpolated surface rather than coarse pixel boundaries, producing much
more natural terrain detail without washing out features.

With Sonny's 20m LiDAR DTM this yields a ~6.7m grid.

Usage: smooth_dem.py <input.tif/vrt> <output.tif> [resample_factor]
"""
import os
import sys
from osgeo import gdal

gdal.UseExceptions()


def main(in_path, out_path, factor=None):
    ds = gdal.Open(in_path)
    if ds is None:
        sys.exit(f"cannot open {in_path}")

    if factor is None:
        factor = int(os.environ.get("RESAMPLE_FACTOR", "3"))

    geot = ds.GetGeoTransform()
    orig_w = ds.RasterXSize
    orig_h = ds.RasterYSize
    orig_px = abs(geot[1])
    nodata = ds.GetRasterBand(1).GetNoDataValue()

    new_w = orig_w * factor
    new_h = orig_h * factor
    new_px = orig_px / factor

    # IMPORTANT: use gdal.Warp (not gdal.ReprojectImage) so nodata is
    # respected. ReprojectImage interpolates across nodata pixels with the
    # cubic kernel, smearing garbage into edges and filling areas with no
    # valid source data with 0.0 (which then generates bogus low-elevation
    # contours). With srcNodata/dstNodata, gdalwarp only blends valid
    # samples and writes nodata where there is none.
    out = gdal.Warp(out_path, ds,
                    format="GTiff",
                    width=new_w,
                    height=new_h,
                    resampleAlg=gdal.GRA_Cubic,
                    srcNodata=nodata,
                    dstNodata=nodata,
                    creationOptions=["TILED=YES", "COMPRESS=LZW", "BIGTIFF=IF_SAFER"])
    if out is None:
        sys.exit(f"gdal.Warp failed for {in_path}")
    out.FlushCache()
    out = None
    ds = None

    print(f"resampled DEM {orig_px*111000:.0f}m/px -> {new_px*111000:.1f}m/px "
          f"({orig_w}x{orig_h} -> {new_w}x{new_h}) -> {out_path}")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit("usage: smooth_dem.py <input.tif/vrt> <output.tif> [factor]")
    factor = int(sys.argv[3]) if len(sys.argv) > 3 else None
    main(sys.argv[1], sys.argv[2], factor)
