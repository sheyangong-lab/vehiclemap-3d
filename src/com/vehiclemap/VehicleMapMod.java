/*
 * Decompiled with CFR 0.152.
 * 
 * Could not load the following classes:
 *  org.slf4j.Logger
 *  org.slf4j.LoggerFactory
 */
package com.vehiclemap;

import com.vehiclemap.bluemap.BlueMapHook;
import com.vehiclemap.config.ModConfig;
import com.vehiclemap.detection.VehicleDetector;
import com.vehiclemap.storage.VehicleNameStore;
import com.vehiclemap.tracking.VehicleTracker;
import com.vehiclemap.models.ModelExporter;
import java.nio.file.Path;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public class VehicleMapMod {
    public static final String MOD_ID = "vehiclemap";
    public static final Logger LOGGER = LoggerFactory.getLogger((String)"vehiclemap");
    private static VehicleMapMod instance;
    private VehicleTracker tracker;
    private VehicleDetector detector;
    private BlueMapHook blueMapHook;
    private VehicleNameStore nameStore;

    public void onModInitialize() {
        instance = this;
        LOGGER.info("VehicleMap initializing...");
    }

    public void onServerStarting(Path worldPath) {
        ModConfig.load();
        this.nameStore = new VehicleNameStore();
        this.nameStore.setStoragePath(worldPath);
        this.detector = new VehicleDetector();
        this.tracker = new VehicleTracker(this.detector, this.nameStore);
        this.tracker.restoreMerges();
        if (ModConfig.ENABLE_VEHICLE_MARKERS) {
            this.blueMapHook = new BlueMapHook(this.tracker);
            this.blueMapHook.register();
        }
        LOGGER.info("VehicleMap server-side initialized");
    }

    public void onServerStopping() {
        if (this.nameStore != null) {
            this.nameStore.save();
            this.nameStore.saveMerges();
        }
        if (this.blueMapHook != null) {
            this.blueMapHook.unregister();
        }
        ModelExporter.shutdown();
        LOGGER.info("VehicleMap server stopped");
    }

    public static VehicleMapMod getInstance() {
        return instance;
    }

    public VehicleTracker getTracker() {
        return this.tracker;
    }

    public VehicleDetector getDetector() {
        return this.detector;
    }

    public BlueMapHook getBlueMapHook() {
        return this.blueMapHook;
    }

    public VehicleNameStore getNameStore() {
        return this.nameStore;
    }
}

