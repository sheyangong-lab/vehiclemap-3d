/*
 * Decompiled with CFR 0.152.
 */
package com.vehiclemap.detection;

public enum VehicleComponentType {
    PROPULSION("\u63a8\u8fdb", "\u87ba\u65cb\u6868/\u63a8\u8fdb\u5668"),
    AERODYNAMIC("\u6c14\u52a8", "\u98ce\u5e06/\u7ffc\u9762/\u6c14\u7403"),
    CONTROL("\u64cd\u63a7", "\u8f6c\u5411\u8f6e/\u53cd\u5e94\u8f6e/\u6cb9\u95e8\u6746"),
    LOCOMOTION("\u884c\u8d70", "\u8f66\u8f6e/\u8f6e\u80ce"),
    SENSOR("\u611f\u77e5", "\u901f\u5ea6/\u9ad8\u5ea6/\u503e\u659c\u4f20\u611f\u5668"),
    SPECIAL("\u7279\u79cd", "\u94bb\u5934/\u5207\u5272\u8f6e");

    private final String category;
    private final String description;

    private VehicleComponentType(String category, String description) {
        this.category = category;
        this.description = description;
    }

    public String getCategory() {
        return this.category;
    }

    public String getDescription() {
        return this.description;
    }
}

