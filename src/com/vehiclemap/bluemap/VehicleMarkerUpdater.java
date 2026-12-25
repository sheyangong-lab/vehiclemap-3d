package com.vehiclemap.bluemap;

import com.vehiclemap.detection.TrackedVehicle;
import com.vehiclemap.models.ModelExporter;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import de.bluecolored.bluemap.api.markers.POIMarker;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Emits only the default BlueMap exclamation POI marker for each qualifying
 * connected vehicle group (more than 3 distinct block materials).
 */
public class VehicleMarkerUpdater {
    private static final String TRIANGLE_SUFFIX = "-tri";
    private static final String LINE_SUFFIX = "-dir";
    private static final String INFO_SUFFIX = "-info";

    public void updateAllMarkers(Map<String, MarkerSet> markerSets, Map<String, String> mapToDimension, Collection<TrackedVehicle> vehicles) {
        for (Map.Entry<String, MarkerSet> entry : markerSets.entrySet()) {
            String mapId = entry.getKey();
            MarkerSet markerSet = entry.getValue();
            String dimensionKey = mapToDimension.get(mapId);
            List<TrackedVehicle> dimVehicles = vehicles.stream()
                    .filter(v -> dimensionKey == null || dimensionKey.equals(v.getDimensionKey()))
                    .collect(Collectors.toList());
            Set<String> visibleIds = dimVehicles.stream()
                    .filter(this::shouldShowMarker)
                    .map(v -> v.getSubLevelId().toString())
                    .collect(Collectors.toSet());
            this.removeStaleMarkers(markerSet, visibleIds);
            for (TrackedVehicle vehicle : dimVehicles) {
                String id = vehicle.getSubLevelId().toString();
                if (!visibleIds.contains(id)) {
                    markerSet.remove(id + TRIANGLE_SUFFIX);
                    markerSet.remove(id + LINE_SUFFIX);
                    markerSet.remove(id + INFO_SUFFIX);
                    continue;
                }
                this.updateVehicleMarker(markerSet, vehicle);
            }
        }
    }

    private boolean shouldShowMarker(TrackedVehicle vehicle) {
        if (vehicle.isMerged()) return false;
        return ModelExporter.isQualifiedVehicle(vehicle.getSubLevelId())
                && ModelExporter.isGroupLeader(vehicle.getSubLevelId());
    }

    private void removeStaleMarkers(MarkerSet markerSet, Set<String> visibleIds) {
        markerSet.getMarkers().entrySet().removeIf(entry -> {
            String key = entry.getKey();
            if (key.endsWith(TRIANGLE_SUFFIX) || key.endsWith(LINE_SUFFIX)) return true;
            if (key.endsWith(INFO_SUFFIX)) {
                String baseId = key.substring(0, key.length() - INFO_SUFFIX.length());
                return !visibleIds.contains(baseId);
            }
            return false;
        });
    }

    private void updateVehicleMarker(MarkerSet markerSet, TrackedVehicle vehicle) {
        String id = vehicle.getSubLevelId().toString();
        double x = vehicle.getX();
        double y = vehicle.getY();
        double z = vehicle.getZ();
        markerSet.put(id + INFO_SUFFIX, vehicle.isLost()
                ? this.createLostInfoMarker(vehicle, x, y, z)
                : this.createInfoMarker(vehicle, x, y, z));
    }

    private POIMarker createInfoMarker(TrackedVehicle vehicle, double x, double y, double z) {
        int materialCount = ModelExporter.getMaterialCount(vehicle.getSubLevelId());
        int connectedCount = ModelExporter.getGroupSize(vehicle.getSubLevelId());
        String label = String.format("%s  X:%.0f Y:%.0f Z:%.0f  %.1fm/s  %d\u79cd\u6750\u6599",
                vehicle.getDisplayName(), x, y, z, vehicle.getSpeed(), materialCount);
        String directionStr = vehicle.hasValidHeading()
                ? String.format("%.0f\u00b0", vehicle.getHeadingDegrees())
                : "\u65b9\u5411\u672a\u77e5";
        String detail = String.format(
                "<div style=\"min-width:220px;font-size:13px;line-height:1.6\">"
                        + "<div style=\"font-size:15px;font-weight:bold;margin-bottom:4px\">%s</div>"
                        + "<div>\u5750\u6807: X%.1f Y%.1f Z%.1f</div>"
                        + "<div>\u822a\u901f: %.1f m/s</div>"
                        + "<div>\u65b9\u5411: %s</div>"
                        + "<div>\u6750\u6599: %d \u79cd</div>"
                        + "<div>\u8fde\u63a5\u7269\u7406\u4f53: %d \u4e2a</div></div>",
                vehicle.getDisplayName(), x, y, z, vehicle.getSpeed(), directionStr, materialCount, connectedCount);
        return POIMarker.builder().label(label).position(x, y, z).detail(detail).build();
    }

    private POIMarker createLostInfoMarker(TrackedVehicle vehicle, double x, double y, double z) {
        int materialCount = ModelExporter.getMaterialCount(vehicle.getSubLevelId());
        int connectedCount = ModelExporter.getGroupSize(vehicle.getSubLevelId());
        String label = String.format("[\u6700\u540e\u4f4d\u7f6e] %s  X:%.0f Y:%.0f Z:%.0f",
                vehicle.getDisplayName(), x, y, z);
        String detail = String.format(
                "<div style=\"min-width:220px;font-size:13px;line-height:1.6\">"
                        + "<div style=\"font-size:15px;font-weight:bold;margin-bottom:4px\">%s [\u6700\u540e\u4f4d\u7f6e]</div>"
                        + "<div>\u5750\u6807: X%.1f Y%.1f Z%.1f</div>"
                        + "<div>\u6750\u6599: %d \u79cd</div>"
                        + "<div>\u8fde\u63a5\u7269\u7406\u4f53: %d \u4e2a</div>"
                        + "<div>\u26a0 \u8f7d\u5177\u5df2\u4ece\u4e16\u754c\u4e2d\u6d88\u5931</div></div>",
                vehicle.getDisplayName(), x, y, z, materialCount, connectedCount);
        return POIMarker.builder().label(label).position(x, y, z).detail(detail).build();
    }
}
