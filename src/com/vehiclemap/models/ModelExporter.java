package com.vehiclemap.models;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.vehiclemap.VehicleMapMod;
import com.vehiclemap.config.ModConfig;
import com.vehiclemap.detection.TrackedVehicle;
import dev.ryanhcode.sable.api.SubLevelHelper;
import dev.ryanhcode.sable.api.sublevel.KinematicContraption;
import dev.ryanhcode.sable.api.sublevel.ServerSubLevelContainer;
import dev.ryanhcode.sable.api.sublevel.SubLevelContainer;
import dev.ryanhcode.sable.companion.math.BoundingBox3i;
import dev.ryanhcode.sable.companion.math.BoundingBox3ic;
import dev.ryanhcode.sable.companion.math.Pose3d;
import dev.ryanhcode.sable.sublevel.ServerSubLevel;
import dev.ryanhcode.sable.sublevel.SubLevel;
import dev.ryanhcode.sable.util.LevelAccelerator;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.Iterator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.level.BlockGetter;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.material.MapColor;
import org.joml.Quaterniond;
import org.joml.Quaterniondc;
import org.joml.Vector3d;
import org.joml.Vector3dc;
import org.slf4j.Logger;

public final class ModelExporter {
    private static final Logger LOGGER = VehicleMapMod.LOGGER;
    private static final Gson GSON = new GsonBuilder().create();
    private static final int EXPORT_INTERVAL = 10;        // ticks between JSON updates (0.5s)
    private static final int MODEL_REFRESH_INTERVAL = 200; // re-read blocks every 10s
    private static final int CACHE_EXPIRY_TICKS = 6200;    // outlive VehicleTracker's 6000-tick lost timeout
    private static final Map<UUID, CachedModel> CACHE = new HashMap<>();
    private static final Map<String, CachedModel> ATTACHMENT_CACHE = new HashMap<>();
    private static final Map<KinematicContraption, ContraptionTrack> CONTRAPTION_TRACKS = new IdentityHashMap<>();
    private static final Map<UUID, GroupStatus> GROUP_STATUS = new HashMap<>();
    private static final Set<UUID> SEEN = new HashSet<>();
    private static final Set<String> SEEN_ATTACHMENTS = new HashSet<>();
    private static final ExecutorService WRITER = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "vehiclemap-model-writer");
        t.setDaemon(true);
        return t;
    });
    private static long lastExportTick = -1L;

    private ModelExporter() {}

    public static void onServerTick(MinecraftServer server, long currentTick) {
        if (!ModConfig.ENABLE_3D_MODELS) return;
        // Sample contraption poses every tick so rotor spin can be extrapolated smoothly
        // between the 10-tick JSON exports without needing a Create compile dependency.
        try {
            updateContraptionTracks(currentTick);
        } catch (Throwable t) {
            LOGGER.warn("VehicleMap contraption tracking failed", t);
        }
        if (currentTick - lastExportTick < EXPORT_INTERVAL) return;
        lastExportTick = currentTick;
        try {
            export(server, currentTick);
        } catch (Throwable t) {
            LOGGER.warn("VehicleMap model export failed", t);
        }
    }

    public static boolean isQualifiedVehicle(UUID subLevelId) {
        GroupStatus status = GROUP_STATUS.get(subLevelId);
        return status != null && status.materialCount >= ModConfig.MIN_VEHICLE_MATERIALS;
    }

    public static boolean isGroupLeader(UUID subLevelId) {
        GroupStatus status = GROUP_STATUS.get(subLevelId);
        return status != null && subLevelId.equals(status.leaderId);
    }

    public static int getMaterialCount(UUID subLevelId) {
        GroupStatus status = GROUP_STATUS.get(subLevelId);
        if (status != null) return status.materialCount;
        CachedModel model = CACHE.get(subLevelId);
        return model != null ? model.materialCount : 0;
    }

    public static int getGroupSize(UUID subLevelId) {
        GroupStatus status = GROUP_STATUS.get(subLevelId);
        return status != null ? status.groupSize : 1;
    }

    public static int getOwnMaterialCount(UUID subLevelId) {
        CachedModel model = CACHE.get(subLevelId);
        return model != null ? model.materialCount : 0;
    }

    public static void shutdown() {
        WRITER.shutdown();
        try {
            WRITER.awaitTermination(2, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    private static void export(MinecraftServer server, long currentTick) {
        SEEN.clear();
        SEEN_ATTACHMENTS.clear();
        ArrayList<LoadedBody> loaded = new ArrayList<>();
        for (ServerLevel level : server.getAllLevels()) {
            ServerSubLevelContainer container = SubLevelContainer.getContainer(level);
            if (container == null) continue;
            LevelAccelerator accelerator = null;
            for (ServerSubLevel subLevel : container.getAllSubLevels()) {
                if (subLevel.isRemoved()) continue;
                UUID id = subLevel.getUniqueId();
                if (id == null) continue;
                SEEN.add(id);
                CachedModel cached = CACHE.get(id);
                if (cached == null || currentTick - cached.extractedTick >= MODEL_REFRESH_INTERVAL) {
                    if (accelerator == null) accelerator = new LevelAccelerator(level);
                    CachedModel fresh = extract(subLevel, level, accelerator, currentTick);
                    if (fresh != null) {
                        cached = fresh;
                        CACHE.put(id, cached);
                    }
                }
                if (cached != null) {
                    cached.lastSeenTick = currentTick;
                    loaded.add(new LoadedBody(level, subLevel, id, cached));
                }
            }
        }
        // Prune models (and marker metadata) for structures that stayed unloaded past both
        // the model cache expiry and VehicleTracker's lost timeout.
        CACHE.entrySet().removeIf(e -> {
            if (!SEEN.contains(e.getKey()) && currentTick - e.getValue().lastSeenTick > CACHE_EXPIRY_TICKS) {
                GROUP_STATUS.remove(e.getKey());
                return true;
            }
            return false;
        });

        // Group loaded sub-levels connected by Sable actors (swivel bearings, joints, etc.)
        // and by legacy VehicleMap manual merges.
        Map<UUID, UUID> parent = new HashMap<>();
        for (LoadedBody body : loaded) parent.put(body.id, body.id);
        for (LoadedBody body : loaded) {
            try {
                for (SubLevel dependency : SubLevelHelper.getConnectedChain(body.subLevel)) {
                    if (dependency == null) continue;
                    UUID depId = dependency.getUniqueId();
                    if (depId == null || depId.equals(body.id) || !parent.containsKey(depId)) continue;
                    union(parent, body.id, depId);
                }
            } catch (Throwable t) {
                LOGGER.warn("Failed to inspect Sable connections for {}: {}", body.id, t.toString());
            }
        }
        VehicleMapMod mod = VehicleMapMod.getInstance();
        if (mod != null && mod.getTracker() != null) {
            Map<UUID, UUID> primarySeen = new HashMap<>();
            for (LoadedBody body : loaded) {
                UUID primary = mod.getTracker().resolvePrimary(body.id);
                UUID first = primarySeen.putIfAbsent(primary, body.id);
                if (first != null) union(parent, first, body.id);
            }
        }

        Map<UUID, List<LoadedBody>> groups = new HashMap<>();
        for (LoadedBody body : loaded) {
            UUID root = find(parent, body.id);
            groups.computeIfAbsent(root, k -> new ArrayList<>()).add(body);
        }

        JsonArray bodies = new JsonArray();
        JsonArray attachments = new JsonArray();
        for (List<LoadedBody> group : groups.values()) {
            UUID leader = chooseLeader(group, mod);
            Set<String> materialNames = new HashSet<>();
            for (LoadedBody body : group) materialNames.addAll(body.model.materialNames);
            int materialCount = materialNames.size();
            boolean qualified = materialCount >= ModConfig.MIN_VEHICLE_MATERIALS;
            for (LoadedBody body : group) {
                GroupStatus status = GROUP_STATUS.computeIfAbsent(body.id, k -> new GroupStatus());
                status.leaderId = leader;
                status.materialCount = materialCount;
                status.groupSize = group.size();
                status.lastSeenTick = currentTick;
            }
            if (!qualified) continue;
            for (LoadedBody body : group) {
                bodies.add(buildBodyJson(body, leader, materialCount, group.size()));
            }
            exportAttachments(group, leader, currentTick, attachments);
        }
        ATTACHMENT_CACHE.entrySet().removeIf(e ->
                !SEEN_ATTACHMENTS.contains(e.getKey())
                        && currentTick - e.getValue().lastSeenTick > CACHE_EXPIRY_TICKS);

        JsonObject root = new JsonObject();
        root.addProperty("version", 1);
        root.addProperty("time", System.currentTimeMillis());
        root.add("bodies", bodies);
        root.add("attachments", attachments);
        String json = GSON.toJson(root);
        Path target = outputPath();
        WRITER.submit(() -> {
            try {
                Files.createDirectories(target.getParent());
                Path tmp = target.resolveSibling(target.getFileName() + ".tmp");
                Files.writeString(tmp, json);
                try {
                    Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
                } catch (Exception e) {
                    Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING);
                }
            } catch (Exception e) {
                LOGGER.warn("Failed to write vehicle model JSON to {}", target, e);
            }
        });
    }

    private static JsonObject buildBodyJson(LoadedBody loaded, UUID leader, int materialCount, int groupSize) {
        ServerSubLevel subLevel = loaded.subLevel;
        CachedModel cached = loaded.model;
        UUID id = loaded.id;
        JsonObject body = new JsonObject();
        body.addProperty("uuid", id.toString());
        body.addProperty("groupId", leader.toString());
        String name = null;
        VehicleMapMod mod = VehicleMapMod.getInstance();
        if (mod != null && mod.getTracker() != null) {
            TrackedVehicle tracked = mod.getTracker().getVehicle(id).orElse(null);
            if (tracked != null && tracked.getName() != null && !tracked.getName().isEmpty()) {
                name = tracked.getName();
            }
        }
        if (name == null && subLevel.getName() != null && !subLevel.getName().isEmpty()) {
            name = subLevel.getName();
        }
        if (name != null) body.addProperty("name", name);
        body.addProperty("dimension", loaded.level.dimension().location().toString());
        body.addProperty("blockCount", cached.blockCount);
        body.addProperty("bodyMaterialCount", cached.materialCount);
        body.addProperty("materialCount", materialCount);
        body.addProperty("connectedCount", groupSize);
        body.addProperty("modelHash", cached.modelHash);

        Pose3d pose = subLevel.logicalPose();
        // World position of the cached model's local origin.
        Vector3d originWorld = new Vector3d(cached.originStorage);
        pose.transformPosition(originWorld);
        Vector3d anchor = pose.position();
        // Offset from the physics anchor (pose.position) to the mesh origin in body-local scaled space.
        Vector3d originOffset = new Vector3d(cached.originStorage).sub(pose.rotationPoint()).mul(pose.scale());
        Quaterniondc q = pose.orientation();
        Vector3dc s = pose.scale();
        body.add("origin", arr(originWorld.x, originWorld.y, originWorld.z));
        body.add("position", arr(anchor.x, anchor.y, anchor.z));
        body.add("originOffset", arr(originOffset.x, originOffset.y, originOffset.z));
        body.add("rotation", arr(q.x(), q.y(), q.z(), q.w()));
        body.add("scale", arr(s.x(), s.y(), s.z()));
        Vector3d velocity = subLevel.latestLinearVelocity;
        Vector3d angularVelocity = subLevel.latestAngularVelocity;
        body.add("velocity", arr(velocity.x, velocity.y, velocity.z));
        body.add("angularVelocity", arr(angularVelocity.x, angularVelocity.y, angularVelocity.z));

        appendModelPayload(body, cached);
        double speed = Math.sqrt(subLevel.latestLinearVelocity.x * subLevel.latestLinearVelocity.x
                + subLevel.latestLinearVelocity.y * subLevel.latestLinearVelocity.y
                + subLevel.latestLinearVelocity.z * subLevel.latestLinearVelocity.z);
        body.addProperty("speed", Math.round(speed * 100.0) / 100.0);
        return body;
    }

    private static void appendModelPayload(JsonObject target, CachedModel cached) {
        JsonArray palette = new JsonArray();
        for (PaletteEntry entry : cached.palette) {
            JsonObject pe = new JsonObject();
            pe.addProperty("name", entry.name);
            pe.add("color", arr(entry.r, entry.g, entry.b));
            pe.addProperty("opaque", entry.opaque);
            JsonObject props = new JsonObject();
            for (Map.Entry<String, String> prop : entry.props.entrySet()) {
                props.addProperty(prop.getKey(), prop.getValue());
            }
            pe.add("props", props);
            palette.add(pe);
        }
        target.add("palette", palette);
        JsonArray blocks = new JsonArray();
        for (int value : cached.blockData) blocks.add(value);
        target.add("blocks", blocks);
    }

    private static void updateContraptionTracks(long currentTick) {
        if (CONTRAPTION_TRACKS.isEmpty()) return;
        Iterator<Map.Entry<KinematicContraption, ContraptionTrack>> it = CONTRAPTION_TRACKS.entrySet().iterator();
        while (it.hasNext()) {
            ContraptionTrack track = it.next().getValue();
            try {
                if (!track.contraption.sable$isValid() || track.subLevel == null || track.subLevel.isRemoved()
                        || currentTick - track.lastSeenTick > CACHE_EXPIRY_TICKS) {
                    it.remove();
                    continue;
                }
                sampleTrack(track, track.subLevel.logicalPose(), currentTick);
            } catch (Throwable t) {
                LOGGER.warn("Failed to update contraption attachment {}: {}", track.id, t.toString());
                it.remove();
            }
        }
    }

    private static void sampleTrack(ContraptionTrack track, Pose3d parentPose, long currentTick) {
        Pose3d localPose = new Pose3d();
        track.contraption.sable$getLocalPose(localPose, 1.0);
        CombinedPose pose = combinePose(parentPose, localPose);
        if (track.posePosition == null) {
            track.velocity.set(track.subLevel.latestLinearVelocity);
            track.angularVelocity.set(0.0, 0.0, 0.0);
        } else if (currentTick > track.lastTick) {
            double dtSec = (currentTick - track.lastTick) / 20.0;
            if (dtSec > 0) {
                track.velocity.set(pose.position).sub(track.posePosition).div(dtSec);
                if (!finite(track.velocity)) track.velocity.set(0.0, 0.0, 0.0);

                Quaterniond delta = new Quaterniond(pose.orientation)
                        .mul(new Quaterniond(track.poseOrientation).conjugate()).normalize();
                if (delta.w < 0) {
                    delta.x = -delta.x; delta.y = -delta.y; delta.z = -delta.z; delta.w = -delta.w;
                }
                double sinHalf = Math.sqrt(delta.x * delta.x + delta.y * delta.y + delta.z * delta.z);
                double angle = 2.0 * Math.atan2(sinHalf, Math.max(-1.0, Math.min(1.0, delta.w)));
                if (sinHalf > 1e-9) {
                    double factor = angle / sinHalf / dtSec;
                    track.angularVelocity.set(delta.x * factor, delta.y * factor, delta.z * factor);
                    if (!finite(track.angularVelocity)) track.angularVelocity.set(0.0, 0.0, 0.0);
                } else {
                    track.angularVelocity.set(0.0, 0.0, 0.0);
                }
            }
        }
        track.localRotationPoint = new Vector3d(localPose.rotationPoint());
        track.posePosition = new Vector3d(pose.position);
        track.poseOrientation = new Quaterniond(pose.orientation);
        track.poseScale = new Vector3d(pose.scale);
        track.lastTick = currentTick;
    }

    private static CombinedPose combinePose(Pose3d parent, Pose3d local) {
        CombinedPose out = new CombinedPose();
        out.orientation.set(parent.orientation()).mul(local.orientation()).normalize();
        out.scale.set(parent.scale()).mul(local.scale());
        out.position.set(local.position()).sub(parent.rotationPoint()).mul(parent.scale());
        parent.orientation().transform(out.position).add(parent.position());
        return out;
    }

    private static boolean finite(Vector3d v) {
        return Double.isFinite(v.x) && Double.isFinite(v.y) && Double.isFinite(v.z);
    }

    private static String contraptionId(KinematicContraption contraption) {
        if (contraption instanceof Entity entity) return entity.getUUID().toString();
        return "contraption-" + Integer.toHexString(System.identityHashCode(contraption));
    }

    private static void exportAttachments(List<LoadedBody> group, UUID leader, long currentTick, JsonArray out) {
        HashSet<String> emitted = new HashSet<>();
        for (LoadedBody body : group) {
            Collection<KinematicContraption> contraptions;
            try {
                contraptions = body.subLevel.getPlot().getContraptions();
            } catch (Throwable t) {
                LOGGER.warn("Failed to inspect contraptions on {}: {}", body.id, t.toString());
                continue;
            }
            if (contraptions == null || contraptions.isEmpty()) continue;
            for (KinematicContraption contraption : contraptions) {
                try {
                    if (contraption == null || !contraption.sable$isValid()) continue;
                    String id = contraptionId(contraption);
                    if (id == null || !emitted.add(id)) continue;
                    ContraptionTrack track = CONTRAPTION_TRACKS.get(contraption);
                    if (track == null) {
                        track = new ContraptionTrack(contraption, id, body.subLevel);
                        CONTRAPTION_TRACKS.put(contraption, track);
                        LOGGER.info("Tracking contraption attachment {} on {}", id, body.id);
                    } else if (track.subLevel != body.subLevel) {
                        track.subLevel = body.subLevel;
                    }
                    if (track.posePosition == null || track.lastTick < currentTick) {
                        sampleTrack(track, body.subLevel.logicalPose(), currentTick);
                    }
                    CachedModel model = ATTACHMENT_CACHE.get(id);
                    if (model == null || currentTick - model.extractedTick >= MODEL_REFRESH_INTERVAL) {
                        CachedModel fresh = extractContraption(id, contraption, body.level, currentTick);
                        if (fresh == null) {
                            ATTACHMENT_CACHE.remove(id);
                            continue;
                        }
                        model = fresh;
                        ATTACHMENT_CACHE.put(id, model);
                    }
                    model.lastSeenTick = currentTick;
                    track.lastSeenTick = currentTick;
                    SEEN_ATTACHMENTS.add(id);
                    out.add(buildAttachmentJson(track, body, leader, model));
                } catch (Throwable t) {
                    LOGGER.warn("Failed to export contraption attachment on {}: {}", body.id, t.toString());
                }
            }
        }
    }

    private static JsonObject buildAttachmentJson(ContraptionTrack track, LoadedBody parent, UUID leader, CachedModel cached) {
        JsonObject out = new JsonObject();
        out.addProperty("uuid", track.id);
        out.addProperty("groupId", leader.toString());
        out.addProperty("parentId", parent.id.toString());
        out.addProperty("kind", "contraption");
        out.addProperty("dimension", parent.level.dimension().location().toString());
        out.addProperty("blockCount", cached.blockCount);
        out.addProperty("bodyMaterialCount", cached.materialCount);
        out.addProperty("modelHash", cached.modelHash);

        Vector3d offset = new Vector3d(cached.originStorage).sub(track.localRotationPoint).mul(track.poseScale);
        Vector3d originWorld = new Vector3d(offset);
        track.poseOrientation.transform(originWorld).add(track.posePosition);
        out.add("origin", arr(originWorld.x, originWorld.y, originWorld.z));
        out.add("position", arr(track.posePosition.x, track.posePosition.y, track.posePosition.z));
        out.add("originOffset", arr(offset.x, offset.y, offset.z));
        out.add("rotation", arr(track.poseOrientation.x, track.poseOrientation.y,
                track.poseOrientation.z, track.poseOrientation.w));
        out.add("scale", arr(track.poseScale.x, track.poseScale.y, track.poseScale.z));
        out.add("velocity", arr(track.velocity.x, track.velocity.y, track.velocity.z));
        out.add("angularVelocity", arr(track.angularVelocity.x, track.angularVelocity.y, track.angularVelocity.z));
        appendModelPayload(out, cached);
        return out;
    }

    private static UUID chooseLeader(List<LoadedBody> group, VehicleMapMod mod) {
        if (mod != null && mod.getTracker() != null) {
            for (LoadedBody body : group) {
                UUID primary = mod.getTracker().resolvePrimary(body.id);
                if (primary.equals(body.id) && mod.getTracker().getMergeGroup(body.id).size() > 1) {
                    return body.id;
                }
            }
        }
        LoadedBody best = null;
        for (LoadedBody body : group) {
            if (best == null || body.model.blockCount > best.model.blockCount
                    || (body.model.blockCount == best.model.blockCount
                    && body.id.toString().compareTo(best.id.toString()) < 0)) {
                best = body;
            }
        }
        return best.id;
    }

    private static UUID find(Map<UUID, UUID> parent, UUID id) {
        UUID p = parent.get(id);
        if (p == null || p.equals(id)) return id;
        UUID root = find(parent, p);
        parent.put(id, root);
        return root;
    }

    private static void union(Map<UUID, UUID> parent, UUID a, UUID b) {
        UUID ra = find(parent, a);
        UUID rb = find(parent, b);
        if (!ra.equals(rb)) parent.put(rb, ra);
    }

    private static Path outputPath() {
        String override = System.getProperty("vehiclemap.modelOutput");
        if (override != null && !override.isEmpty()) return Path.of(override);
        return Path.of("bluemap", "web", "vehiclemap", "live.json");
    }

    private static CachedModel extract(ServerSubLevel subLevel, ServerLevel level, LevelAccelerator accelerator, long currentTick) {
        try {
            BoundingBox3ic ib = subLevel.getPlot().getBoundingBox();
            if (ib == null || ib == BoundingBox3i.EMPTY) return null;
            int minX = ib.minX(), minY = ib.minY(), minZ = ib.minZ();
            int maxX = ib.maxX(), maxY = ib.maxY(), maxZ = ib.maxZ();
            if (maxX < minX || maxY < minY || maxZ < minZ) return null;
            // Guard against corrupt plots (the 2026-12-10 extreme-Y Sable cleanup).
            long volume = (long) (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);
            if (volume <= 0 || volume > 16_000_000L) {
                LOGGER.warn("Skipping Sable sub-level {} with suspicious bounds {}..{} (volume {})", subLevel.getUniqueId(), minX + "," + minY + "," + minZ, maxX + "," + maxY + "," + maxZ, volume);
                return null;
            }
            ArrayList<PaletteEntry> paletteList = new ArrayList<>();
            HashMap<BlockState, Integer> paletteIndex = new HashMap<>();
            HashSet<String> materialNames = new HashSet<>();
            int[] localBlocks = new int[256];
            int localBlockCount = 0;
            BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
            for (int x = minX; x <= maxX; x++) {
                for (int y = minY; y <= maxY; y++) {
                    for (int z = minZ; z <= maxZ; z++) {
                        pos.set(x, y, z);
                        BlockState state = accelerator.getBlockState(pos);
                        if (state.isAir()) continue;
                        Integer p = paletteIndex.get(state);
                        if (p == null) {
                            p = paletteList.size();
                            paletteIndex.put(state, p);
                            MapColor mc = state.getMapColor(level, pos);
                            int packed = mc.calculateRGBColor(MapColor.Brightness.NORMAL);
                            int r = packed & 0xFF;
                            int g = (packed >> 8) & 0xFF;
                            int b = (packed >> 16) & 0xFF;
                            if ((r | g | b) == 0) { r = 136; g = 136; b = 136; }
                            String blockName = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
                            materialNames.add(blockName);
                            TreeMap<String, String> props = new TreeMap<>();
                            for (Map.Entry<?, ?> prop : state.getValues().entrySet()) {
                                Object propKey = prop.getKey();
                                Object propVal = prop.getValue();
                                String key;
                                try {
                                    key = (String) propKey.getClass().getMethod("getName").invoke(propKey);
                                } catch (Exception ex) {
                                    key = String.valueOf(propKey);
                                }
                                String value;
                                if (propVal instanceof Enum<?> en) {
                                    value = en.name().toLowerCase(Locale.ROOT);
                                } else {
                                    value = String.valueOf(propVal);
                                }
                                props.put(key, value);
                            }
                            paletteList.add(new PaletteEntry(blockName, r, g, b, state.canOcclude(), props));
                        }
                        int n = localBlockCount + 4;
                        if (n > localBlocks.length) {
                            localBlocks = java.util.Arrays.copyOf(localBlocks, Math.max(n, localBlocks.length * 2));
                        }
                        localBlocks[localBlockCount++] = x - minX;
                        localBlocks[localBlockCount++] = y - minY;
                        localBlocks[localBlockCount++] = z - minZ;
                        localBlocks[localBlockCount++] = p;
                    }
                }
            }
            int[] blocks = java.util.Arrays.copyOf(localBlocks, localBlockCount);
            CachedModel model = new CachedModel();
            model.palette = paletteList.toArray(new PaletteEntry[0]);
            model.blockData = blocks;
            model.blockCount = localBlockCount / 4;
            model.materialNames = materialNames;
            model.materialCount = materialNames.size();
            int paletteHash = 1;
            for (PaletteEntry entry : paletteList) {
                paletteHash = 31 * paletteHash + entry.name.hashCode();
                paletteHash = 31 * paletteHash + (entry.r << 16 | entry.g << 8 | entry.b);
                paletteHash = 31 * paletteHash + (entry.opaque ? 1 : 0);
                for (Map.Entry<String, String> prop : entry.props.entrySet()) {
                    paletteHash = 31 * paletteHash + prop.getKey().hashCode();
                    paletteHash = 31 * paletteHash + prop.getValue().hashCode();
                }
            }
            model.modelHash = 31 * java.util.Arrays.hashCode(blocks) + paletteHash;
            model.originStorage = new Vector3d(minX, minY, minZ);
            model.extractedTick = currentTick;
            model.lastSeenTick = currentTick;
            return model;
        } catch (Throwable t) {
            LOGGER.warn("Failed to extract Sable model for {}: {}", subLevel.getUniqueId(), t.toString());
            return null;
        }
    }

    private static CachedModel extractContraption(String id, KinematicContraption contraption,
            ServerLevel level, long currentTick) {
        try {
            BoundingBox3i bounds = new BoundingBox3i();
            contraption.sable$getLocalBounds(bounds);
            if (bounds == BoundingBox3i.EMPTY) return null;
            int minX = bounds.minX, minY = bounds.minY, minZ = bounds.minZ;
            int maxX = bounds.maxX, maxY = bounds.maxY, maxZ = bounds.maxZ;
            if (maxX < minX || maxY < minY || maxZ < minZ) return null;
            long volume = (long) (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);
            if (volume <= 0 || volume > 16_000_000L) {
                LOGGER.warn("Skipping contraption {} with suspicious bounds {}..{} (volume {})",
                        id, minX + "," + minY + "," + minZ, maxX + "," + maxY + "," + maxZ, volume);
                return null;
            }
            BlockGetter world = contraption.sable$blockGetter();
            if (world == null) return null;
            ArrayList<PaletteEntry> paletteList = new ArrayList<>();
            HashMap<BlockState, Integer> paletteIndex = new HashMap<>();
            HashSet<String> materialNames = new HashSet<>();
            int[] localBlocks = new int[256];
            int localBlockCount = 0;
            BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
            for (int x = minX; x <= maxX; x++) {
                for (int y = minY; y <= maxY; y++) {
                    for (int z = minZ; z <= maxZ; z++) {
                        pos.set(x, y, z);
                        BlockState state = world.getBlockState(pos);
                        if (state == null || state.isAir()) continue;
                        Integer p = paletteIndex.get(state);
                        if (p == null) {
                            p = paletteList.size();
                            paletteIndex.put(state, p);
                            MapColor mc = state.getMapColor(level, pos);
                            int packed = mc.calculateRGBColor(MapColor.Brightness.NORMAL);
                            int r = packed & 0xFF;
                            int g = (packed >> 8) & 0xFF;
                            int b = (packed >> 16) & 0xFF;
                            if ((r | g | b) == 0) { r = 136; g = 136; b = 136; }
                            String blockName = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
                            materialNames.add(blockName);
                            TreeMap<String, String> props = new TreeMap<>();
                            for (Map.Entry<?, ?> prop : state.getValues().entrySet()) {
                                Object propKey = prop.getKey();
                                Object propVal = prop.getValue();
                                String key;
                                try {
                                    key = (String) propKey.getClass().getMethod("getName").invoke(propKey);
                                } catch (Exception ex) {
                                    key = String.valueOf(propKey);
                                }
                                String value;
                                if (propVal instanceof Enum<?> en) {
                                    value = en.name().toLowerCase(Locale.ROOT);
                                } else {
                                    value = String.valueOf(propVal);
                                }
                                props.put(key, value);
                            }
                            paletteList.add(new PaletteEntry(blockName, r, g, b, state.canOcclude(), props));
                        }
                        int n = localBlockCount + 4;
                        if (n > localBlocks.length) {
                            localBlocks = java.util.Arrays.copyOf(localBlocks, Math.max(n, localBlocks.length * 2));
                        }
                        localBlocks[localBlockCount++] = x - minX;
                        localBlocks[localBlockCount++] = y - minY;
                        localBlocks[localBlockCount++] = z - minZ;
                        localBlocks[localBlockCount++] = p;
                    }
                }
            }
            if (localBlockCount == 0) return null;
            int[] blocks = java.util.Arrays.copyOf(localBlocks, localBlockCount);
            CachedModel model = new CachedModel();
            model.palette = paletteList.toArray(new PaletteEntry[0]);
            model.blockData = blocks;
            model.blockCount = localBlockCount / 4;
            model.materialNames = materialNames;
            model.materialCount = materialNames.size();
            int paletteHash = 1;
            for (PaletteEntry entry : paletteList) {
                paletteHash = 31 * paletteHash + entry.name.hashCode();
                paletteHash = 31 * paletteHash + (entry.r << 16 | entry.g << 8 | entry.b);
                paletteHash = 31 * paletteHash + (entry.opaque ? 1 : 0);
                for (Map.Entry<String, String> prop : entry.props.entrySet()) {
                    paletteHash = 31 * paletteHash + prop.getKey().hashCode();
                    paletteHash = 31 * paletteHash + prop.getValue().hashCode();
                }
            }
            model.modelHash = 31 * java.util.Arrays.hashCode(blocks) + paletteHash;
            model.originStorage = new Vector3d(minX, minY, minZ);
            model.extractedTick = currentTick;
            model.lastSeenTick = currentTick;
            return model;
        } catch (Throwable t) {
            LOGGER.warn("Failed to extract contraption model for {}: {}", id, t.toString());
            return null;
        }
    }

    private static JsonArray arr(double... values) {
        JsonArray a = new JsonArray();
        for (double v : values) a.add(v);
        return a;
    }

    private static final class LoadedBody {
        final ServerLevel level;
        final ServerSubLevel subLevel;
        final UUID id;
        final CachedModel model;
        LoadedBody(ServerLevel level, ServerSubLevel subLevel, UUID id, CachedModel model) {
            this.level = level;
            this.subLevel = subLevel;
            this.id = id;
            this.model = model;
        }
    }

    private static final class PaletteEntry {
        final String name;
        final int r, g, b;
        final boolean opaque;
        final Map<String, String> props;
        PaletteEntry(String name, int r, int g, int b, boolean opaque, Map<String, String> props) {
            this.name = name; this.r = r; this.g = g; this.b = b; this.opaque = opaque; this.props = props;
        }
    }

    private static final class CachedModel {
        PaletteEntry[] palette;
        int[] blockData;
        int blockCount;
        Set<String> materialNames;
        int materialCount;
        int modelHash;
        Vector3d originStorage;
        long extractedTick;
        long lastSeenTick;
    }

    private static final class GroupStatus {
        UUID leaderId;
        int materialCount;
        int groupSize;
        long lastSeenTick;
    }
    private static final class CombinedPose {
        final Vector3d position = new Vector3d();
        final Quaterniond orientation = new Quaterniond();
        final Vector3d scale = new Vector3d();
    }

    private static final class ContraptionTrack {
        final KinematicContraption contraption;
        final String id;
        ServerSubLevel subLevel;
        long lastTick = -1L;
        long lastSeenTick = 0L;
        Vector3d posePosition;
        Quaterniond poseOrientation;
        Vector3d poseScale;
        Vector3d localRotationPoint;
        final Vector3d velocity = new Vector3d();
        final Vector3d angularVelocity = new Vector3d();

        ContraptionTrack(KinematicContraption contraption, String id, ServerSubLevel subLevel) {
            this.contraption = contraption;
            this.id = id;
            this.subLevel = subLevel;
        }
    }
}
