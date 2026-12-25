/*
 * Decompiled with CFR 0.152.
 * 
 * Could not load the following classes:
 *  de.bluecolored.bluemap.api.BlueMapAPI
 *  de.bluecolored.bluemap.api.BlueMapMap
 *  de.bluecolored.bluemap.api.markers.MarkerSet
 *  org.slf4j.Logger
 */
package com.vehiclemap.bluemap;

import com.vehiclemap.VehicleMapMod;
import com.vehiclemap.bluemap.VehicleMarkerUpdater;
import com.vehiclemap.tracking.VehicleTracker;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;

public class BlueMapHook {
    private static final Logger LOGGER = VehicleMapMod.LOGGER;
    private static final String MARKER_SET_ID = "vehiclemap";
    private final VehicleTracker tracker;
    private final VehicleMarkerUpdater markerUpdater;
    private final ConcurrentHashMap<String, MarkerSet> markerSets = new ConcurrentHashMap();
    private final ConcurrentHashMap<String, String> mapToDimension = new ConcurrentHashMap();
    private boolean registered = false;

    public BlueMapHook(VehicleTracker tracker) {
        this.tracker = tracker;
        this.markerUpdater = new VehicleMarkerUpdater();
    }

    public void register() {
        BlueMapAPI.onEnable(this::onBlueMapEnable);
        BlueMapAPI.onDisable(this::onBlueMapDisable);
        this.registered = true;
        LOGGER.info("BlueMap hook registered");
    }

    public void unregister() {
        if (this.registered) {
            this.markerSets.clear();
            this.registered = false;
        }
    }

    private void onBlueMapEnable(BlueMapAPI api) {
        LOGGER.info("BlueMap API enabled, setting up marker sets");
        for (BlueMapMap map : api.getMaps()) {
            MarkerSet markerSet = MarkerSet.builder().label("\u8f7d\u5177\u6807\u8bb0 (VehicleMap)").toggleable(Boolean.valueOf(true)).defaultHidden(Boolean.valueOf(false)).build();
            map.getMarkerSets().put(MARKER_SET_ID, markerSet);
            this.markerSets.put(map.getId(), markerSet);
            String worldId = map.getWorld().getId().toLowerCase();
            String dimKey = worldId.contains("nether") ? "minecraft:the_nether" : (worldId.contains("end") ? "minecraft:the_end" : "minecraft:overworld");
            this.mapToDimension.put(map.getId(), dimKey);
            LOGGER.info("Created marker set for map: {} (dimension: {})", (Object)map.getId(), (Object)dimKey);
        }
    }

    private void onBlueMapDisable(BlueMapAPI api) {
        LOGGER.info("BlueMap API disabled, cleaning up");
        this.markerSets.clear();
        this.mapToDimension.clear();
    }

    public void updateMarkers() {
        if (this.markerSets.isEmpty()) {
            return;
        }
        this.markerUpdater.updateAllMarkers(this.markerSets, this.mapToDimension, this.tracker.getTrackedVehicles());
    }
}

