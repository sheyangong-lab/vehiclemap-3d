/*
 * Decompiled with CFR 0.152.
 * 
 * Could not load the following classes:
 *  dev.ryanhcode.sable.api.sublevel.ServerSubLevelContainer
 *  dev.ryanhcode.sable.api.sublevel.SubLevelContainer
 *  dev.ryanhcode.sable.companion.math.Pose3d
 *  dev.ryanhcode.sable.sublevel.ServerSubLevel
 *  dev.ryanhcode.sable.sublevel.SubLevel
 *  net.minecraft.core.BlockPos
 *  net.minecraft.server.MinecraftServer
 *  net.minecraft.server.level.ServerLevel
 *  net.minecraft.world.level.block.entity.BlockEntity
 *  net.neoforged.neoforge.event.tick.ServerTickEvent$Post
 *  org.joml.Vector3d
 */
package com.vehiclemap.neoforge;

import com.vehiclemap.VehicleMapMod;
import com.vehiclemap.config.ModConfig;
import com.vehiclemap.detection.TrackedVehicle;
import com.vehiclemap.detection.VehicleDetector;
import com.vehiclemap.tracking.VehicleTracker;
import com.vehiclemap.models.ModelExporter;
import dev.ryanhcode.sable.api.sublevel.ServerSubLevelContainer;
import dev.ryanhcode.sable.api.sublevel.SubLevelContainer;
import dev.ryanhcode.sable.companion.math.Pose3d;
import dev.ryanhcode.sable.sublevel.ServerSubLevel;
import dev.ryanhcode.sable.sublevel.SubLevel;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import net.minecraft.core.BlockPos;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.neoforged.neoforge.event.tick.ServerTickEvent;
import org.joml.Vector3d;

public class ServerEventHandler {
    private static long tickCounter = 0L;
    private static boolean sableAvailable = true;
    private static final long LOST_TIMEOUT = 6000L;
    private static final int MATERIALIZE_CHECK_RADIUS = 8;

    public static void onServerTick(ServerTickEvent.Post event) {
        VehicleMapMod mod = VehicleMapMod.getInstance();
        if (mod == null || mod.getTracker() == null) {
            return;
        }
        ++tickCounter;
        if (!sableAvailable) {
            return;
        }
        MinecraftServer server = event.getServer();
        VehicleTracker tracker = mod.getTracker();
        try {
            Set<UUID> activeIds = ServerEventHandler.discoverAndUpdateAll(server.getAllLevels(), tracker, tickCounter);
            if (tickCounter % 6000L == 0L) {
                VehicleMapMod.LOGGER.debug("VehicleMap tick {}: tracking {} vehicles", (Object)tickCounter, (Object)tracker.getTrackedVehicles().size());
            }
            tracker.updateHeadingFromPlayers(server.getAllLevels());
            if (tickCounter % (long)ModConfig.COMPONENT_SCAN_INTERVAL == 0L) {
                ServerEventHandler.cleanupOrphans(activeIds, tracker, server.getAllLevels());
            }
            ModelExporter.onServerTick(server, tickCounter);
            if (ModConfig.ENABLE_VEHICLE_MARKERS && tickCounter % (long)ModConfig.MARKER_UPDATE_INTERVAL == 0L && mod.getBlueMapHook() != null) {
                mod.getBlueMapHook().updateMarkers();
            }
        }
        catch (NoClassDefFoundError e) {
            VehicleMapMod.LOGGER.warn("Sable not available, disabling vehicle scanning");
            sableAvailable = false;
        }
    }

    private static Set<UUID> discoverAndUpdateAll(Iterable<ServerLevel> levels, VehicleTracker tracker, long currentTick) {
        HashSet<UUID> activeIds = new HashSet<UUID>();
        for (ServerLevel level : levels) {
            ServerSubLevelContainer container = SubLevelContainer.getContainer((ServerLevel)level);
            if (container == null) {
                if (tickCounter % 6000L != 0L) continue;
                VehicleMapMod.LOGGER.debug("No SubLevelContainer for level: {}", (Object)level.dimension().location());
                continue;
            }
            for (ServerSubLevel subLevel : container.getAllSubLevels()) {
                UUID uuid = subLevel.getUniqueId();
                activeIds.add(uuid);
                try {
                    TrackedVehicle vehicle = tracker.getVehicle(uuid).orElse(null);
                    if (vehicle == null) {
                        vehicle = tracker.addOrUpdateVehicle(uuid, 0);
                        UUID primary = tracker.resolvePrimary(uuid);
                        if (!primary.equals(uuid)) {
                            vehicle.setMergedPrimary(primary);
                        }
                        VehicleMapMod.LOGGER.debug("Discovered new SubLevel: {}", (Object)uuid);
                    }
                    vehicle.setDimensionKey(level.dimension().location().toString());
                    ServerEventHandler.updateVehicleFromSubLevel(vehicle, (SubLevel)subLevel, tracker, currentTick);
                }
                catch (Exception e) {
                    VehicleMapMod.LOGGER.warn("Error updating SubLevel {}: {}", (Object)uuid, (Object)e.getMessage());
                }
            }
        }
        return activeIds;
    }

    private static void cleanupOrphans(Set<UUID> activeIds, VehicleTracker tracker, Iterable<ServerLevel> levels) {
        VehicleDetector detector = VehicleMapMod.getInstance().getDetector();
        ArrayList<UUID> toRemove = new ArrayList<UUID>();
        for (TrackedVehicle vehicle : tracker.getTrackedVehicles()) {
            if (!activeIds.contains(vehicle.getSubLevelId())) {
                if (!vehicle.isLost()) {
                    if (detector != null && ServerEventHandler.hasComponentsNearby(vehicle, levels, detector)) {
                        toRemove.add(vehicle.getSubLevelId());
                        VehicleMapMod.LOGGER.debug("Vehicle {} materialized at ({:.0f}, {:.0f}, {:.0f}), removing marker", new Object[]{vehicle.getSubLevelId(), vehicle.getX(), vehicle.getY(), vehicle.getZ()});
                        continue;
                    }
                    vehicle.setLost(true, tickCounter);
                    VehicleMapMod.LOGGER.debug("Vehicle {} lost (last pos: {:.0f}, {:.0f}, {:.0f})", new Object[]{vehicle.getSubLevelId(), vehicle.getX(), vehicle.getY(), vehicle.getZ()});
                    continue;
                }
                if (tickCounter - vehicle.getLostTick() <= 6000L) continue;
                toRemove.add(vehicle.getSubLevelId());
                continue;
            }
            if (!vehicle.isLost()) continue;
            vehicle.setLost(false, 0L);
        }
        for (UUID id : toRemove) {
            tracker.removeVehicle(id);
        }
    }

    private static boolean hasComponentsNearby(TrackedVehicle vehicle, Iterable<ServerLevel> levels, VehicleDetector detector) {
        int cx = (int)vehicle.getX();
        int cy = (int)vehicle.getY();
        int cz = (int)vehicle.getZ();
        for (ServerLevel level : levels) {
            int found = 0;
            for (int dx = -8; dx <= 8; dx += 2) {
                for (int dy = -8; dy <= 8; dy += 2) {
                    for (int dz = -8; dz <= 8; dz += 2) {
                        BlockPos pos = new BlockPos(cx + dx, cy + dy, cz + dz);
                        BlockEntity be = level.getBlockEntity(pos);
                        if (be == null || !detector.detectComponent(be).isPresent() || ++found < 2) continue;
                        return true;
                    }
                }
            }
        }
        return false;
    }

    private static void updateVehicleFromSubLevel(TrackedVehicle vehicle, SubLevel subLevel, VehicleTracker tracker, long currentTick) {
        Pose3d pose = subLevel.logicalPose();
        Vector3d position = pose.position();
        double x = position.x();
        double y = position.y();
        double z = position.z();
        double velX = 0.0;
        double velY = 0.0;
        double velZ = 0.0;
        if (subLevel instanceof ServerSubLevel) {
            ServerSubLevel serverSubLevel = (ServerSubLevel)subLevel;
            try {
                Vector3d velocity = serverSubLevel.latestLinearVelocity;
                velX = velocity.x();
                velY = velocity.y();
                velZ = velocity.z();
            }
            catch (Exception exception) {
                // empty catch block
            }
        }
        tracker.updateVehicleState(vehicle.getSubLevelId(), x, y, z, velX, velY, velZ, currentTick);
    }
}

