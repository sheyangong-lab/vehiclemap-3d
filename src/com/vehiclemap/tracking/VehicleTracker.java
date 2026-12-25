/*
 * Decompiled with CFR 0.152.
 * 
 * Could not load the following classes:
 *  dev.ryanhcode.sable.Sable
 *  dev.ryanhcode.sable.api.sublevel.ServerSubLevelContainer
 *  dev.ryanhcode.sable.api.sublevel.SubLevelContainer
 *  dev.ryanhcode.sable.sublevel.ServerSubLevel
 *  dev.ryanhcode.sable.sublevel.SubLevel
 *  net.minecraft.core.Vec3i
 *  net.minecraft.server.level.ServerLevel
 *  net.minecraft.server.level.ServerPlayer
 *  net.minecraft.world.level.Level
 *  net.minecraft.world.phys.Vec3
 *  org.slf4j.Logger
 */
package com.vehiclemap.tracking;

import com.vehiclemap.VehicleMapMod;
import com.vehiclemap.config.ModConfig;
import com.vehiclemap.detection.TrackedVehicle;
import com.vehiclemap.detection.VehicleDetector;
import com.vehiclemap.storage.VehicleNameStore;
import dev.ryanhcode.sable.Sable;
import dev.ryanhcode.sable.api.sublevel.ServerSubLevelContainer;
import dev.ryanhcode.sable.api.sublevel.SubLevelContainer;
import dev.ryanhcode.sable.sublevel.ServerSubLevel;
import dev.ryanhcode.sable.sublevel.SubLevel;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import net.minecraft.core.Vec3i;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.level.Level;
import net.minecraft.world.phys.Vec3;
import org.slf4j.Logger;

public class VehicleTracker {
    private static final Logger LOGGER = VehicleMapMod.LOGGER;
    private static final int MIN_COMPONENTS = 2;
    private final VehicleDetector detector;
    private final VehicleNameStore nameStore;
    private final Map<UUID, TrackedVehicle> trackedVehicles = new ConcurrentHashMap<UUID, TrackedVehicle>();
    private final Map<UUID, Set<UUID>> mergeGroups = new ConcurrentHashMap<UUID, Set<UUID>>();
    private final Map<UUID, UUID> mergeMemberToPrimary = new ConcurrentHashMap<UUID, UUID>();

    public VehicleTracker(VehicleDetector detector, VehicleNameStore nameStore) {
        this.detector = detector;
        this.nameStore = nameStore;
    }

    public Collection<TrackedVehicle> getTrackedVehicles() {
        return Collections.unmodifiableCollection(this.trackedVehicles.values());
    }

    public Optional<TrackedVehicle> getVehicle(UUID subLevelId) {
        return Optional.ofNullable(this.trackedVehicles.get(subLevelId));
    }

    public TrackedVehicle addOrUpdateVehicle(UUID subLevelId, int componentCount) {
        TrackedVehicle vehicle = this.trackedVehicles.get(subLevelId);
        if (vehicle == null) {
            vehicle = new TrackedVehicle(subLevelId);
            String savedName = this.nameStore.getName(subLevelId);
            UUID savedOwner = this.nameStore.getNamedBy(subLevelId);
            if (savedName != null) {
                vehicle.setName(savedName);
            }
            if (savedOwner != null) {
                vehicle.setNamedBy(savedOwner);
            }
            this.trackedVehicles.put(subLevelId, vehicle);
            LOGGER.debug("New vehicle detected: {} ({} components)", (Object)subLevelId, (Object)componentCount);
        }
        vehicle.setComponentCount(componentCount);
        return vehicle;
    }

    public void removeVehicle(UUID subLevelId) {
        TrackedVehicle removed = this.trackedVehicles.remove(subLevelId);
        if (removed != null) {
            this.nameStore.removeName(subLevelId);
            this.nameStore.save();
            LOGGER.debug("Vehicle removed: {} (cleaned up name data)", (Object)subLevelId);
        }
    }

    public void updateVehicleState(UUID subLevelId, double x, double y, double z, double velX, double velY, double velZ, long currentTick) {
        TrackedVehicle vehicle = this.trackedVehicles.get(subLevelId);
        if (vehicle == null) {
            return;
        }
        vehicle.updatePosition(x, y, z, currentTick);
        double speed = Math.sqrt(velX * velX + velY * velY + velZ * velZ);
        vehicle.updateMovement(speed, vehicle.getHeading(), vehicle.hasValidHeading());
    }

    public void updateHeadingFromPlayers(Iterable<ServerLevel> levels) {
        for (ServerLevel level : levels) {
            ServerSubLevelContainer container = SubLevelContainer.getContainer((ServerLevel)level);
            if (container == null) continue;
            for (ServerSubLevel subLevel : container.getAllSubLevels()) {
                TrackedVehicle vehicle = this.trackedVehicles.get(subLevel.getUniqueId());
                if (vehicle == null) continue;
                this.calculatePlayerHeading(vehicle, (SubLevel)subLevel, (Level)level);
            }
        }
    }

    private void calculatePlayerHeading(TrackedVehicle vehicle, SubLevel subLevel, Level level) {
        if (!(level instanceof ServerLevel)) {
            return;
        }
        ServerLevel serverLevel = (ServerLevel)level;
        ArrayList<Vec3> movingDirections = new ArrayList<Vec3>();
        for (ServerPlayer player : serverLevel.players()) {
            double dz;
            double dx;
            double horizontalSpeed;
            SubLevel playerSubLevel = Sable.HELPER.getContaining(player.level(), (Vec3i)player.blockPosition());
            if (playerSubLevel == null || !playerSubLevel.getUniqueId().equals(subLevel.getUniqueId()) || (horizontalSpeed = Math.sqrt((dx = player.getX() - player.xOld) * dx + (dz = player.getZ() - player.zOld) * dz)) < ModConfig.PLAYER_MIN_MOVE_SPEED) continue;
            movingDirections.add(new Vec3(dx, 0.0, dz));
        }
        if (movingDirections.isEmpty()) {
            return;
        }
        if (movingDirections.size() == 1) {
            Vec3 dir = (Vec3)movingDirections.getFirst();
            double heading = Math.atan2(-dir.x, dir.z);
            vehicle.updateMovement(vehicle.getSpeed(), heading, true);
            return;
        }
        Vec3 reference = ((Vec3)movingDirections.getFirst()).normalize();
        double referenceAngle = Math.atan2(-reference.x, reference.z);
        double sumDx = reference.x;
        double sumDz = reference.z;
        boolean conflicting = false;
        for (int i = 1; i < movingDirections.size(); ++i) {
            Vec3 dir = ((Vec3)movingDirections.get(i)).normalize();
            double angle = Math.atan2(-dir.x, dir.z);
            double diff = Math.abs(referenceAngle - angle);
            if (diff > Math.PI) {
                diff = Math.PI * 2 - diff;
            }
            if (Math.toDegrees(diff) > ModConfig.PLAYER_DIRECTION_CONFLICT_ANGLE) {
                conflicting = true;
                break;
            }
            sumDx += dir.x;
            sumDz += dir.z;
        }
        if (conflicting) {
            vehicle.updateMovement(vehicle.getSpeed(), vehicle.getHeading(), false);
        } else {
            double heading = Math.atan2(-sumDx, sumDz);
            vehicle.updateMovement(vehicle.getSpeed(), heading, true);
        }
    }

    public void setVehicleName(UUID subLevelId, String name, UUID playerUuid) {
        TrackedVehicle vehicle = this.trackedVehicles.get(subLevelId);
        if (vehicle != null) {
            vehicle.setName(name);
            vehicle.setNamedBy(playerUuid);
            this.nameStore.setName(subLevelId, name, playerUuid);
            this.nameStore.save();
        }
    }

    public void removeVehicleName(UUID subLevelId) {
        TrackedVehicle vehicle = this.trackedVehicles.get(subLevelId);
        if (vehicle != null) {
            vehicle.setName(null);
            vehicle.setNamedBy(null);
            this.nameStore.removeName(subLevelId);
            this.nameStore.save();
        }
    }

    public boolean isVehicle(int componentCount) {
        return componentCount >= 2;
    }

    public TrackedVehicle forceAddVehicle(UUID subLevelId) {
        TrackedVehicle vehicle = this.trackedVehicles.get(subLevelId);
        if (vehicle == null) {
            vehicle = new TrackedVehicle(subLevelId);
            String savedName = this.nameStore.getName(subLevelId);
            UUID savedOwner = this.nameStore.getNamedBy(subLevelId);
            if (savedName != null) {
                vehicle.setName(savedName);
            }
            if (savedOwner != null) {
                vehicle.setNamedBy(savedOwner);
            }
            this.trackedVehicles.put(subLevelId, vehicle);
            LOGGER.debug("Force-added vehicle: {}", (Object)subLevelId);
        }
        return vehicle;
    }

    public boolean mergeVehicles(UUID primaryId, UUID secondaryId) {
        if (primaryId.equals(secondaryId)) {
            return false;
        }
        this.forceAddVehicle(primaryId);
        this.forceAddVehicle(secondaryId);
        UUID effectivePrimary = this.resolvePrimary(primaryId);
        this.mergeGroups.computeIfAbsent(effectivePrimary, k -> ConcurrentHashMap.newKeySet());
        Set<UUID> group = this.mergeGroups.get(effectivePrimary);
        group.add(secondaryId);
        group.add(effectivePrimary);
        this.mergeMemberToPrimary.put(secondaryId, effectivePrimary);
        TrackedVehicle secondary = this.trackedVehicles.get(secondaryId);
        if (secondary != null) {
            secondary.setMergedPrimary(effectivePrimary);
        }
        this.nameStore.setMerge(secondaryId, effectivePrimary);
        LOGGER.info("Merged {} into group led by {}", (Object)secondaryId, (Object)effectivePrimary);
        return true;
    }

    public UUID resolvePrimary(UUID subLevelId) {
        return this.mergeMemberToPrimary.getOrDefault(subLevelId, subLevelId);
    }

    public Set<UUID> getMergeGroup(UUID primaryId) {
        return this.mergeGroups.getOrDefault(primaryId, Set.of(primaryId));
    }

    public boolean isMergedSecondary(UUID subLevelId) {
        return this.mergeMemberToPrimary.containsKey(subLevelId) && !this.mergeMemberToPrimary.get(subLevelId).equals(subLevelId);
    }

    public boolean unmerge(UUID subLevelId) {
        TrackedVehicle vehicle;
        UUID primary = this.mergeMemberToPrimary.remove(subLevelId);
        if (primary == null) {
            return false;
        }
        Set<UUID> group = this.mergeGroups.get(primary);
        if (group != null) {
            group.remove(subLevelId);
            if (group.size() <= 1) {
                this.mergeGroups.remove(primary);
                this.mergeMemberToPrimary.remove(primary);
            }
        }
        if ((vehicle = this.trackedVehicles.get(subLevelId)) != null) {
            vehicle.setMergedPrimary(null);
        }
        this.nameStore.removeMerge(subLevelId);
        return true;
    }

    public void restoreMerges() {
        Map<String, String> merges = this.nameStore.getAllMerges();
        for (Map.Entry<String, String> entry : merges.entrySet()) {
            UUID secondary = UUID.fromString(entry.getKey());
            UUID primary = UUID.fromString(entry.getValue());
            this.mergeMemberToPrimary.put(secondary, primary);
            this.mergeGroups.computeIfAbsent(primary, k -> ConcurrentHashMap.newKeySet());
            this.mergeGroups.get(primary).add(secondary);
            this.mergeGroups.get(primary).add(primary);
        }
        LOGGER.info("Restored {} merge relationships", (Object)merges.size());
    }
}

