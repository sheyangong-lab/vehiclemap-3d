/*
 * Decompiled with CFR 0.152.
 * 
 * Could not load the following classes:
 *  com.mojang.brigadier.CommandDispatcher
 *  com.mojang.brigadier.arguments.ArgumentType
 *  com.mojang.brigadier.arguments.BoolArgumentType
 *  com.mojang.brigadier.arguments.StringArgumentType
 *  com.mojang.brigadier.builder.LiteralArgumentBuilder
 *  com.mojang.brigadier.context.CommandContext
 *  com.mojang.brigadier.exceptions.CommandSyntaxException
 *  dev.ryanhcode.sable.Sable
 *  dev.ryanhcode.sable.sublevel.SubLevel
 *  net.minecraft.commands.CommandSourceStack
 *  net.minecraft.commands.Commands
 *  net.minecraft.core.BlockPos
 *  net.minecraft.core.Vec3i
 *  net.minecraft.network.chat.Component
 *  net.minecraft.server.level.ServerPlayer
 *  net.minecraft.world.phys.BlockHitResult
 *  net.minecraft.world.phys.HitResult
 *  net.minecraft.world.phys.HitResult$Type
 *  org.slf4j.Logger
 */
package com.vehiclemap.command;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.ArgumentType;
import com.mojang.brigadier.arguments.BoolArgumentType;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import com.vehiclemap.VehicleMapMod;
import com.vehiclemap.detection.TrackedVehicle;
import com.vehiclemap.tracking.VehicleTracker;
import dev.ryanhcode.sable.Sable;
import dev.ryanhcode.sable.sublevel.SubLevel;
import java.util.Collection;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Vec3i;
import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.HitResult;
import org.slf4j.Logger;

public class VehicleNameCommand {
    private static final Logger LOGGER = VehicleMapMod.LOGGER;
    private static final Map<UUID, UUID> playerMergePrimary = new ConcurrentHashMap<UUID, UUID>();

    public static void register(CommandDispatcher<CommandSourceStack> dispatcher) {
        dispatcher.register((LiteralArgumentBuilder)((LiteralArgumentBuilder)((LiteralArgumentBuilder)((LiteralArgumentBuilder)((LiteralArgumentBuilder)Commands.literal((String)"vehiclemap").then(Commands.literal((String)"name").then(Commands.argument((String)"isVehicle", (ArgumentType)BoolArgumentType.bool()).then(Commands.argument((String)"name", (ArgumentType)StringArgumentType.greedyString()).executes(VehicleNameCommand::nameVehicle))))).then(Commands.literal((String)"remove").executes(VehicleNameCommand::removeVehicleName))).then(Commands.literal((String)"list").executes(VehicleNameCommand::listVehicles))).then(Commands.literal((String)"merge").executes(VehicleNameCommand::mergeVehicle))).then(Commands.literal((String)"unmerge").executes(VehicleNameCommand::unmergeVehicle)));
    }

    private static int nameVehicle(CommandContext<CommandSourceStack> context) throws CommandSyntaxException {
        ServerPlayer player = ((CommandSourceStack)context.getSource()).getPlayerOrException();
        String name = StringArgumentType.getString(context, (String)"name");
        boolean isVehicle = BoolArgumentType.getBool(context, (String)"isVehicle");
        VehicleTracker tracker = VehicleMapMod.getInstance().getTracker();
        if (tracker == null) {
            player.sendSystemMessage((Component)Component.literal((String)"VehicleMap \u672a\u521d\u59cb\u5316"));
            return 0;
        }
        return VehicleNameCommand.resolveTargetSubLevel(player, rawSubLevelId -> {
            UUID subLevelId = tracker.resolvePrimary((UUID)rawSubLevelId);
            if (isVehicle) {
                TrackedVehicle vehicle = tracker.getVehicle(subLevelId).orElse(null);
                if (vehicle == null) {
                    vehicle = tracker.forceAddVehicle(subLevelId);
                }
                if (!vehicle.canRename(player.getUUID())) {
                    player.sendSystemMessage((Component)Component.literal((String)"\u4f60\u6ca1\u6709\u6743\u9650\u4fee\u6539\u8fd9\u4e2a\u8f7d\u5177\u7684\u540d\u79f0\uff08\u53ea\u6709\u9996\u6b21\u547d\u540d\u8005\u53ef\u4ee5\uff09"));
                    return;
                }
                tracker.setVehicleName(subLevelId, name, player.getUUID());
                vehicle.setManuallyMarked(true);
                player.sendSystemMessage((Component)Component.literal((String)("\u8f7d\u5177\u5df2\u547d\u540d\u4e3a: " + name + " (\u6807\u8bb0\u4e3a\u8f7d\u5177)")));
            } else {
                tracker.removeVehicle(subLevelId);
                tracker.removeVehicleName(subLevelId);
                player.sendSystemMessage((Component)Component.literal((String)"\u5df2\u79fb\u9664\u8be5\u7269\u7406\u7ed3\u6784\u7684\u8f7d\u5177\u6807\u8bb0"));
            }
        });
    }

    private static int removeVehicleName(CommandContext<CommandSourceStack> context) throws CommandSyntaxException {
        ServerPlayer player = ((CommandSourceStack)context.getSource()).getPlayerOrException();
        VehicleTracker tracker = VehicleMapMod.getInstance().getTracker();
        if (tracker == null) {
            player.sendSystemMessage((Component)Component.literal((String)"VehicleMap \u672a\u521d\u59cb\u5316"));
            return 0;
        }
        return VehicleNameCommand.resolveTargetSubLevel(player, subLevelId -> {
            TrackedVehicle vehicle = tracker.getVehicle((UUID)subLevelId).orElse(null);
            if (vehicle != null && !vehicle.canRename(player.getUUID())) {
                player.sendSystemMessage((Component)Component.literal((String)"\u4f60\u6ca1\u6709\u6743\u9650\u79fb\u9664\u8fd9\u4e2a\u8f7d\u5177\u7684\u540d\u79f0"));
                return;
            }
            tracker.removeVehicleName((UUID)subLevelId);
            player.sendSystemMessage((Component)Component.literal((String)"\u8f7d\u5177\u540d\u79f0\u5df2\u79fb\u9664"));
        });
    }

    private static int listVehicles(CommandContext<CommandSourceStack> context) throws CommandSyntaxException {
        ServerPlayer player = ((CommandSourceStack)context.getSource()).getPlayerOrException();
        VehicleTracker tracker = VehicleMapMod.getInstance().getTracker();
        if (tracker == null) {
            player.sendSystemMessage((Component)Component.literal((String)"VehicleMap \u672a\u521d\u59cb\u5316"));
            return 0;
        }
        Collection<TrackedVehicle> vehicles = tracker.getTrackedVehicles();
        if (vehicles.isEmpty()) {
            player.sendSystemMessage((Component)Component.literal((String)"\u5f53\u524d\u6ca1\u6709\u68c0\u6d4b\u5230\u8f7d\u5177"));
            return 0;
        }
        player.sendSystemMessage((Component)Component.literal((String)("=== \u68c0\u6d4b\u5230\u7684\u8f7d\u5177 (" + vehicles.size() + ") ===")));
        for (TrackedVehicle v : vehicles) {
            String info = String.format("  %s | \u901f\u5ea6: %.1f m/s | \u5750\u6807: %.0f, %.0f, %.0f", v.getDisplayName(), v.getSpeed(), v.getX(), v.getY(), v.getZ());
            player.sendSystemMessage((Component)Component.literal((String)info));
        }
        return vehicles.size();
    }

    private static int mergeVehicle(CommandContext<CommandSourceStack> context) throws CommandSyntaxException {
        ServerPlayer player = ((CommandSourceStack)context.getSource()).getPlayerOrException();
        VehicleTracker tracker = VehicleMapMod.getInstance().getTracker();
        if (tracker == null) {
            player.sendSystemMessage((Component)Component.literal((String)"VehicleMap \u672a\u521d\u59cb\u5316"));
            return 0;
        }
        return VehicleNameCommand.resolveTargetSubLevel(player, secondaryId -> {
            UUID playerId = player.getUUID();
            UUID primaryId = playerMergePrimary.get(playerId);
            if (primaryId == null) {
                playerMergePrimary.put(playerId, (UUID)secondaryId);
                player.sendSystemMessage((Component)Component.literal((String)"\u5df2\u8bbe\u7f6e\u4e3b\u7ed3\u6784\u3002\u8bf7\u5bf9\u51c6\u53e6\u4e00\u4e2a\u7269\u7406\u7ed3\u6784\u518d\u6b21\u6267\u884c /vehiclemap merge \u6765\u5408\u5e76\u3002"));
                return;
            }
            if (primaryId.equals(secondaryId)) {
                player.sendSystemMessage((Component)Component.literal((String)"\u4e0d\u80fd\u5c06\u81ea\u5df1\u5408\u5e76\u5230\u81ea\u5df1\u3002\u7528 /vehiclemap merge \u5bf9\u51c6\u53e6\u4e00\u4e2a\u7ed3\u6784\u3002"));
                return;
            }
            boolean success = tracker.mergeVehicles(primaryId, (UUID)secondaryId);
            if (success) {
                player.sendSystemMessage((Component)Component.literal((String)("\u5df2\u5c06 " + String.valueOf(secondaryId) + " \u5408\u5e76\u5230 " + String.valueOf(primaryId) + " \u7ec4\u4e2d")));
            } else {
                player.sendSystemMessage((Component)Component.literal((String)"\u5408\u5e76\u5931\u8d25"));
            }
            playerMergePrimary.remove(playerId);
        });
    }

    private static int unmergeVehicle(CommandContext<CommandSourceStack> context) throws CommandSyntaxException {
        ServerPlayer player = ((CommandSourceStack)context.getSource()).getPlayerOrException();
        VehicleTracker tracker = VehicleMapMod.getInstance().getTracker();
        if (tracker == null) {
            player.sendSystemMessage((Component)Component.literal((String)"VehicleMap \u672a\u521d\u59cb\u5316"));
            return 0;
        }
        return VehicleNameCommand.resolveTargetSubLevel(player, subLevelId -> {
            boolean success = tracker.unmerge((UUID)subLevelId);
            if (success) {
                player.sendSystemMessage((Component)Component.literal((String)("\u5df2\u5c06 " + String.valueOf(subLevelId) + " \u4ece\u5408\u5e76\u7ec4\u4e2d\u5206\u79bb")));
            } else {
                player.sendSystemMessage((Component)Component.literal((String)"\u8be5\u7ed3\u6784\u4e0d\u5728\u4efb\u4f55\u5408\u5e76\u7ec4\u4e2d"));
            }
        });
    }

    private static int resolveTargetSubLevel(ServerPlayer player, Consumer<UUID> action) {
        try {
            HitResult hitResult = player.pick(64.0, 0.0f, false);
            if (hitResult.getType() == HitResult.Type.BLOCK) {
                BlockPos hitPos = ((BlockHitResult)hitResult).getBlockPos();
                SubLevel subLevel = Sable.HELPER.getContaining(player.level(), (Vec3i)hitPos);
                if (subLevel != null) {
                    action.accept(subLevel.getUniqueId());
                    return 1;
                }
                player.sendSystemMessage((Component)Component.literal((String)"\u8be5\u65b9\u5757\u4e0d\u5728\u4efb\u4f55\u7269\u7406\u7ed3\u6784\u4e2d"));
                return 0;
            }
        }
        catch (NoClassDefFoundError e) {
            player.sendSystemMessage((Component)Component.literal((String)"Sable \u672a\u5b89\u88c5\uff0c\u65e0\u6cd5\u68c0\u6d4b"));
        }
        catch (Exception e) {
            LOGGER.error("Error resolving target", (Throwable)e);
            player.sendSystemMessage((Component)Component.literal((String)("\u51fa\u9519: " + e.getMessage())));
        }
        player.sendSystemMessage((Component)Component.literal((String)"\u8bf7\u5bf9\u51c6\u8f7d\u5177\u65b9\u5757\u540e\u91cd\u8bd5"));
        return 0;
    }
}

