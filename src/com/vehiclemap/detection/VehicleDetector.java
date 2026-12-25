/*
 * Decompiled with CFR 0.152.
 * 
 * Could not load the following classes:
 *  dev.ryanhcode.sable.api.block.BlockEntitySubLevelReactionWheel
 *  dev.ryanhcode.sable.api.block.BlockSubLevelLiftProvider
 *  dev.ryanhcode.sable.api.block.propeller.BlockEntityPropeller
 *  net.minecraft.world.level.block.entity.BlockEntity
 *  org.slf4j.Logger
 */
package com.vehiclemap.detection;

import com.vehiclemap.VehicleMapMod;
import com.vehiclemap.detection.VehicleComponentType;
import dev.ryanhcode.sable.api.block.BlockEntitySubLevelReactionWheel;
import dev.ryanhcode.sable.api.block.BlockSubLevelLiftProvider;
import dev.ryanhcode.sable.api.block.propeller.BlockEntityPropeller;
import java.util.Optional;
import net.minecraft.world.level.block.entity.BlockEntity;
import org.slf4j.Logger;

public class VehicleDetector {
    private static final Logger LOGGER = VehicleMapMod.LOGGER;

    public Optional<VehicleComponentType> detectComponent(BlockEntity blockEntity) {
        if (blockEntity instanceof BlockEntityPropeller) {
            return Optional.of(VehicleComponentType.PROPULSION);
        }
        if (blockEntity.getBlockState().getBlock() instanceof BlockSubLevelLiftProvider) {
            return Optional.of(VehicleComponentType.AERODYNAMIC);
        }
        if (blockEntity instanceof BlockEntitySubLevelReactionWheel) {
            return Optional.of(VehicleComponentType.CONTROL);
        }
        String className = blockEntity.getClass().getName().toLowerCase();
        if (className.contains("wheelmount") || className.contains("tirelike")) {
            return Optional.of(VehicleComponentType.LOCOMOTION);
        }
        if (className.contains("velocitysensor") || className.contains("altitudesensor") || className.contains("gimbalsensor")) {
            return Optional.of(VehicleComponentType.SENSOR);
        }
        if (className.contains("steeringwheel") || className.contains("throttlelever") || className.contains("swivelbearing")) {
            return Optional.of(VehicleComponentType.CONTROL);
        }
        if (className.contains("propeller") && !className.contains("blockentitypropeller")) {
            return Optional.of(VehicleComponentType.PROPULSION);
        }
        if (className.contains("balloon")) {
            return Optional.of(VehicleComponentType.AERODYNAMIC);
        }
        if (className.contains("borehead") || className.contains("rockcutter")) {
            return Optional.of(VehicleComponentType.SPECIAL);
        }
        return Optional.empty();
    }
}

