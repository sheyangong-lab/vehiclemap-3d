/*
 * Decompiled with CFR 0.152.
 * 
 * Could not load the following classes:
 *  com.google.gson.Gson
 *  com.google.gson.GsonBuilder
 *  com.google.gson.reflect.TypeToken
 *  org.slf4j.Logger
 */
package com.vehiclemap.storage;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.reflect.TypeToken;
import com.vehiclemap.VehicleMapMod;
import java.lang.reflect.Type;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.OpenOption;
import java.nio.file.Path;
import java.nio.file.attribute.FileAttribute;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;

public class VehicleNameStore {
    private static final Logger LOGGER = VehicleMapMod.LOGGER;
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
    private final Map<String, VehicleRecord> records = new HashMap<String, VehicleRecord>();
    private final Map<String, String> mergeMap = new HashMap<String, String>();
    private Path storagePath;
    private Path mergePath;

    public void setStoragePath(Path worldPath) {
        Path dir = worldPath.resolve("data").resolve("vehiclemap");
        this.storagePath = dir.resolve("names.json");
        this.mergePath = dir.resolve("merges.json");
        this.load();
        this.loadMerges();
    }

    public void load() {
        if (this.storagePath == null) {
            return;
        }
        this.records.clear();
        try {
            if (Files.exists(this.storagePath, new LinkOption[0])) {
                Type type;
                String json = Files.readString(this.storagePath);
                Map<String, VehicleRecord> loaded = GSON.fromJson(json, new TypeToken<Map<String, VehicleRecord>>(){}.getType());
                if (loaded != null) {
                    this.records.putAll(loaded);
                }
                LOGGER.info("Loaded {} vehicle records", (Object)this.records.size());
            }
        }
        catch (Exception e) {
            LOGGER.error("Failed to load vehicle names", (Throwable)e);
        }
    }

    public void save() {
        if (this.storagePath == null) {
            return;
        }
        try {
            Files.createDirectories(this.storagePath.getParent(), new FileAttribute[0]);
            String json = GSON.toJson(this.records);
            Files.writeString(this.storagePath, (CharSequence)json, new OpenOption[0]);
        }
        catch (Exception e) {
            LOGGER.error("Failed to save vehicle names", (Throwable)e);
        }
    }

    public String getName(UUID subLevelId) {
        VehicleRecord r = this.records.get(subLevelId.toString());
        return r != null ? r.name : null;
    }

    public UUID getNamedBy(UUID subLevelId) {
        VehicleRecord r = this.records.get(subLevelId.toString());
        return r != null && r.namedBy != null ? UUID.fromString(r.namedBy) : null;
    }

    public void setName(UUID subLevelId, String name, UUID playerUuid) {
        this.records.put(subLevelId.toString(), new VehicleRecord(name, playerUuid.toString()));
    }

    public void removeName(UUID subLevelId) {
        this.records.remove(subLevelId.toString());
    }

    public void setMerge(UUID secondary, UUID primary) {
        this.mergeMap.put(secondary.toString(), primary.toString());
        this.saveMerges();
    }

    public void removeMerge(UUID secondary) {
        this.mergeMap.remove(secondary.toString());
        this.saveMerges();
    }

    public UUID getMergePrimary(UUID secondary) {
        String primary = this.mergeMap.get(secondary.toString());
        return primary != null ? UUID.fromString(primary) : null;
    }

    public Map<String, String> getAllMerges() {
        return Collections.unmodifiableMap(this.mergeMap);
    }

    public void loadMerges() {
        if (this.mergePath == null) {
            return;
        }
        this.mergeMap.clear();
        try {
            if (Files.exists(this.mergePath, new LinkOption[0])) {
                Type type;
                String json = Files.readString(this.mergePath);
                Map<String, String> loaded = GSON.fromJson(json, new TypeToken<Map<String, String>>(){}.getType());
                if (loaded != null) {
                    this.mergeMap.putAll(loaded);
                }
                LOGGER.info("Loaded {} merge records", (Object)this.mergeMap.size());
            }
        }
        catch (Exception e) {
            LOGGER.error("Failed to load merge data", (Throwable)e);
        }
    }

    public void saveMerges() {
        if (this.mergePath == null) {
            return;
        }
        try {
            Files.createDirectories(this.mergePath.getParent(), new FileAttribute[0]);
            String json = GSON.toJson(this.mergeMap);
            Files.writeString(this.mergePath, (CharSequence)json, new OpenOption[0]);
        }
        catch (Exception e) {
            LOGGER.error("Failed to save merge data", (Throwable)e);
        }
    }

    private static class VehicleRecord {
        String name;
        String namedBy;

        VehicleRecord(String name, String namedBy) {
            this.name = name;
            this.namedBy = namedBy;
        }
    }
}

