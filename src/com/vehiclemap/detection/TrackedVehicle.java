/*
 * Decompiled with CFR 0.152.
 */
package com.vehiclemap.detection;

import java.util.UUID;

public class TrackedVehicle {
    private final UUID subLevelId;
    private String dimensionKey;
    private String name;
    private UUID namedBy;
    private double x;
    private double y;
    private double z;
    private double speed;
    private double heading;
    private boolean hasValidHeading;
    private boolean manuallyMarked;
    private long lastUpdateTick;
    private int componentCount;
    private boolean lost;
    private long lostTick;
    private UUID mergedPrimary;

    public TrackedVehicle(UUID subLevelId) {
        this.subLevelId = subLevelId;
        this.name = null;
        this.hasValidHeading = false;
        this.manuallyMarked = false;
    }

    public UUID getSubLevelId() {
        return this.subLevelId;
    }

    public String getDisplayName() {
        return this.name != null ? this.name : "\u672a\u77e5\u8f7d\u5177";
    }

    public String getName() {
        return this.name;
    }

    public void setName(String name) {
        this.name = name;
    }

    public UUID getNamedBy() {
        return this.namedBy;
    }

    public void setNamedBy(UUID namedBy) {
        this.namedBy = namedBy;
    }

    public boolean hasCustomName() {
        return this.name != null && !this.name.isEmpty();
    }

    public boolean canRename(UUID playerUuid) {
        if (this.namedBy == null) {
            return true;
        }
        return this.namedBy.equals(playerUuid);
    }

    public double getX() {
        return this.x;
    }

    public double getY() {
        return this.y;
    }

    public double getZ() {
        return this.z;
    }

    public String getDimensionKey() {
        return this.dimensionKey;
    }

    public void setDimensionKey(String key) {
        this.dimensionKey = key;
    }

    public double getSpeed() {
        return this.speed;
    }

    public double getHeading() {
        return this.heading;
    }

    public boolean hasValidHeading() {
        return this.hasValidHeading;
    }

    public long getLastUpdateTick() {
        return this.lastUpdateTick;
    }

    public int getComponentCount() {
        return this.componentCount;
    }

    public void updatePosition(double x, double y, double z, long currentTick) {
        this.x = x;
        this.y = y;
        this.z = z;
        this.lastUpdateTick = currentTick;
    }

    public void updateMovement(double speed, double heading, boolean hasValidHeading) {
        this.speed = speed;
        this.heading = heading;
        this.hasValidHeading = hasValidHeading;
    }

    public void setComponentCount(int count) {
        this.componentCount = count;
    }

    public boolean isManuallyMarked() {
        return this.manuallyMarked;
    }

    public void setManuallyMarked(boolean manuallyMarked) {
        this.manuallyMarked = manuallyMarked;
    }

    public boolean isLost() {
        return this.lost;
    }

    public void setLost(boolean lost, long tick) {
        this.lost = lost;
        if (lost) {
            this.lostTick = tick;
        }
    }

    public long getLostTick() {
        return this.lostTick;
    }

    public UUID getMergedPrimary() {
        return this.mergedPrimary;
    }

    public void setMergedPrimary(UUID primary) {
        this.mergedPrimary = primary;
    }

    public boolean isMerged() {
        return this.mergedPrimary != null;
    }

    public double getHeadingDegrees() {
        double deg = Math.toDegrees(this.heading) % 360.0;
        if (deg < 0.0) {
            deg += 360.0;
        }
        return deg;
    }

    public boolean equals(Object o) {
        if (this == o) {
            return true;
        }
        if (o == null || this.getClass() != o.getClass()) {
            return false;
        }
        TrackedVehicle that = (TrackedVehicle)o;
        return this.subLevelId.equals(that.subLevelId);
    }

    public int hashCode() {
        return this.subLevelId.hashCode();
    }
}

