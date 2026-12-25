/*
 * Decompiled with CFR 0.152.
 * 
 * Could not load the following classes:
 *  org.slf4j.Logger
 */
package com.vehiclemap.config;

import com.vehiclemap.VehicleMapMod;
import org.slf4j.Logger;

public class ModConfig {
    private static final Logger LOGGER = VehicleMapMod.LOGGER;
    public static int COMPONENT_SCAN_INTERVAL = 100;
    public static int POSITION_UPDATE_INTERVAL = 1;
    public static int MARKER_UPDATE_INTERVAL = 2;
    public static int MIN_VEHICLE_COMPONENTS = 2;
    public static double TRIANGLE_SIZE = 4.0;
    public static double DIRECTION_LINE_LENGTH = 10.0;
    public static boolean SHOW_DIRECTION_LINE = true;
    public static boolean SHOW_INFO_LABEL = true;
    public static double NAME_COMMAND_RANGE = 64.0;
    public static double PLAYER_MIN_MOVE_SPEED = 0.05;
    public static double PLAYER_DIRECTION_CONFLICT_ANGLE = 45.0;
    public static boolean ENABLE_3D_MODELS = true;
    public static boolean ENABLE_VEHICLE_MARKERS = true;
    public static int MIN_VEHICLE_MATERIALS = 4; // more than 3 distinct block types

    public static void load() {
        LOGGER.info("VehicleMap config loaded (defaults)");
    }
}

