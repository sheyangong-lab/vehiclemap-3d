/*
 * Decompiled with CFR 0.152.
 * 
 * Could not load the following classes:
 *  com.mojang.brigadier.CommandDispatcher
 *  net.minecraft.commands.CommandSourceStack
 *  net.minecraft.server.MinecraftServer
 *  net.minecraft.server.level.ServerLevel
 *  net.minecraft.world.level.Level
 *  net.minecraft.world.level.storage.LevelResource
 *  net.neoforged.bus.api.IEventBus
 *  net.neoforged.fml.common.Mod
 *  net.neoforged.neoforge.common.NeoForge
 *  net.neoforged.neoforge.event.RegisterCommandsEvent
 *  net.neoforged.neoforge.event.server.ServerStartingEvent
 *  net.neoforged.neoforge.event.server.ServerStoppingEvent
 */
package com.vehiclemap.neoforge;

import com.mojang.brigadier.CommandDispatcher;
import com.vehiclemap.VehicleMapMod;
import com.vehiclemap.command.VehicleNameCommand;
import com.vehiclemap.neoforge.ServerEventHandler;
import java.nio.file.Path;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.storage.LevelResource;
import net.neoforged.bus.api.IEventBus;
import net.neoforged.fml.common.Mod;
import net.neoforged.neoforge.common.NeoForge;
import net.neoforged.neoforge.event.RegisterCommandsEvent;
import net.neoforged.neoforge.event.server.ServerStartingEvent;
import net.neoforged.neoforge.event.server.ServerStoppingEvent;

@Mod(value="vehiclemap")
public class NeoForgeMod {
    public NeoForgeMod(IEventBus modEventBus) {
        VehicleMapMod mod = new VehicleMapMod();
        mod.onModInitialize();
        NeoForge.EVENT_BUS.addListener(this::onServerStarting);
        NeoForge.EVENT_BUS.addListener(this::onServerStopping);
        NeoForge.EVENT_BUS.addListener(this::onRegisterCommands);
        NeoForge.EVENT_BUS.addListener(ServerEventHandler::onServerTick);
    }

    private void onServerStarting(ServerStartingEvent event) {
        MinecraftServer server = event.getServer();
        ServerLevel overworld = server.getLevel(Level.OVERWORLD);
        Path worldPath = overworld != null ? overworld.getServer().getWorldPath(LevelResource.ROOT) : Path.of("world", new String[0]);
        VehicleMapMod.getInstance().onServerStarting(worldPath);
    }

    private void onServerStopping(ServerStoppingEvent event) {
        VehicleMapMod.getInstance().onServerStopping();
    }

    private void onRegisterCommands(RegisterCommandsEvent event) {
        VehicleNameCommand.register((CommandDispatcher<CommandSourceStack>)event.getDispatcher());
    }
}

