#!/usr/bin/env python3
"""从已审计的本地快照导出 World 内核使用的真实资料子集。

用法（在本目录）：
    python scripts/export-world-data.py --db ../data/snapshot-12110347055781877730/industrial.sqlite

只导出真正进入首轮场景的配方和机器。扩展 WORLD_RECIPES / WORLD_MACHINES 后重跑即可，
运行时不会读取旧网页工程或 SQLite。
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT.parent / "data" / "snapshot-12110347055781877730" / "industrial.sqlite"
OUTPUT = ROOT / "data" / "world-data.json"

WORLD_RECIPES = [
    # 首批可跑通的实际链：铁锭 → 铁板 → 铁门。
    "gtceu:macerator/macerate_iron_ingot",
    "gtceu:bender/bend_iron_to_plate",
    "gtceu:assembler/iron_door",
]

WORLD_HANDCRAFTS = [
    # 一条普通手工配方与一条原来需要手工具的配方；工具不进入运行时输入。
    "minecraft:oak_planks",
    "gtceu:shaped/acacia_planks_saw",
]

WORLD_MACHINES = [
    "gtceu:lv_macerator",
    "gtceu:lv_bender",
    "gtceu:lv_assembler",
    # 用于验证“大型机 = 固定主机 + 可选仓室”的实例接口；
    # 其专属倍率、结构与并行公式尚未核定，首轮不会用它生产。
    "gtceu:large_assembler",
]

EXTRA_ITEM_IDS = [
    # 启动箱里的电池箱部署套件；电池在部署时作为套件内容装好。
    "gtceu:lv_battery_buffer_4x",
]

TIER_KEYS = [
    "ulv", "lv", "mv", "hv", "ev", "iv", "luv",
    "zpm", "uv", "uhv", "uev", "uiv", "uxv", "opv", "max",
]
TIER_NAMES = [
    "ULV", "LV", "MV", "HV", "EV", "IV", "LuV",
    "ZPM", "UV", "UHV", "UEV", "UIV", "UXV", "OpV", "MAX",
]
TIER_ALT = "|".join(sorted(TIER_KEYS, key=len, reverse=True))
TIER_ZH_ALT = "|".join(sorted(TIER_NAMES, key=len, reverse=True))
HUGE_STACK = 2147483647


def read_record(db: sqlite3.Connection, dataset: str, record_id: str):
    row = db.execute(
        "SELECT data FROM records WHERE dataset=? AND id=?", (dataset, record_id)
    ).fetchone()
    if row is None:
        raise KeyError(f"missing {dataset}:{record_id}")
    return json.loads(row[0])


def read_jsonl(path: Path):
    with path.open(encoding="utf8") as fp:
        for line in fp:
            row = json.loads(line)
            yield row["id"], row["data"]


def plain(text: str) -> str:
    return re.sub(r"§.", "", str(text)).strip()


def number(text: str) -> int:
    return int(str(text).replace(",", ""))


def storage_parts(tooltips: dict, locales: dict) -> list[dict]:
    """从实际物品提示读出普通/巨型 仓、总线、总成 的形状。"""

    patterns = [
        ("hatch", "normal", re.compile(rf"^gtceu:({TIER_ALT})_(input|output)_hatch$")),
        ("bus", "normal", re.compile(rf"^gtceu:({TIER_ALT})_(input|output)_bus$")),
        ("dual", "normal", re.compile(rf"^gtceu:({TIER_ALT})_dual_(input|output)_hatch$")),
        ("hatch", "huge", re.compile(rf"^gtceu:({TIER_ALT})_huge_(input|output)_hatch$")),
        ("bus", "huge", re.compile(rf"^gtmthings:({TIER_ALT})_huge_item_(import|export)_bus$")),
        ("dual", "huge", re.compile(rf"^gtmthings:({TIER_ALT})_huge_(dual|output_dual)_hatch$")),
    ]
    out = []
    for item_id, raw in tooltips.items():
        for family, variant, pattern in patterns:
            match = pattern.match(item_id)
            if not match:
                continue
            tier_key, direction = match.groups()
            role = "output" if direction in ("output", "export", "output_dual") else "input"
            tier = TIER_KEYS.index(tier_key)
            lines = [plain(line) for line in raw.get("tooltip", [])]
            text = "\n".join(lines)
            slots_match = re.search(r"物品槽位数量[：:]\s*([\d,]+)", text)
            item_slots = number(slots_match.group(1)) if slots_match else 0
            multi = re.search(
                r"流体容量[：:]\s*共\s*([\d,]+)\s*个流体槽[，,]\s*每个\s*([\d,]+)\s*mB", text
            )
            single = re.search(r"流体容量[：:]\s*([\d,]+)\s*mB", text)
            if multi:
                fluid_cells = number(multi.group(1))
                fluid_capacity = number(multi.group(2))
            elif single:
                fluid_cells = 1
                fluid_capacity = number(single.group(1))
            else:
                fluid_cells = 0
                fluid_capacity = 0
            huge_match = re.search(r"每个槽位最多可存储\s*([\d,]+)\s*个物品", text)
            huge_limit = number(huge_match.group(1)) if huge_match else None
            provisional = False
            if variant == "huge" and item_slots:
                item_mode = "huge"
                if huge_limit is None and "2^31-1" in text:
                    huge_limit = HUGE_STACK
                if huge_limit is None:
                    # 巨型总成的提示缺少物品格容量句；暂沿用同族巨型总线的上限。
                    huge_limit = HUGE_STACK
                    provisional = True
            elif item_slots:
                item_mode = "normal"
            else:
                item_mode = None
            kind = {
                "hatch": f"fluid_{role}_hatch",
                "bus": f"item_{role}_bus",
                "dual": f"dual_{role}_hatch",
            }[family]
            loc = locales.get("block/" + item_id) or locales.get("item/" + item_id) or {}
            out.append({
                "id": item_id,
                "name": loc.get("zh_cn", raw.get("name", item_id)),
                "kind": kind,
                "variant": variant,
                "role": role,
                "tier": tier,
                "itemSlots": item_slots,
                "itemMode": item_mode,
                "itemStackLimit": huge_limit,
                "itemStackLimitProvisional": provisional,
                "fluidCells": fluid_cells,
                "fluidCapacityPerCell": fluid_capacity,
            })
    return sorted(out, key=lambda row: (row["kind"], row["variant"], row["tier"], row["role"]))


def battery_buffers(tooltips: dict, locales: dict) -> list[dict]:
    pattern = re.compile(rf"^gtceu:({TIER_ALT})_battery_buffer_(4x|8x|16x)$")
    out = []
    for item_id, raw in tooltips.items():
        match = pattern.match(item_id)
        if not match:
            continue
        tier_key, size = match.groups()
        text = "\n".join(plain(line) for line in raw.get("tooltip", []))
        slots = re.search(r"物品槽位数量[：:]\s*(\d+)", text)
        input_amps = re.search(r"输入电流上限[：:]\s*(\d+)A", text)
        output_amps = re.search(r"输出电流上限[：:]\s*(\d+)A", text)
        loc = locales.get("block/" + item_id) or locales.get("item/" + item_id) or {}
        out.append({
            "id": item_id,
            "name": loc.get("zh_cn", raw.get("name", item_id)),
            "tier": TIER_KEYS.index(tier_key),
            "slots": number(slots.group(1)) if slots else number(size[:-1]),
            "inputAmps": number(input_amps.group(1)) if input_amps else None,
            "outputAmps": number(output_amps.group(1)) if output_amps else None,
        })
    return sorted(out, key=lambda row: (row["tier"], row["slots"]))


def batteries(tooltips: dict, locales: dict) -> list[dict]:
    """可充电池的容量与等级只在本地化提示里；不把普通同 ID 材料当电池。"""

    out = []
    for item_id, raw in tooltips.items():
        lines = [plain(line) for line in raw.get("tooltip", [])]
        text = "\n".join(lines)
        if "可充电电池" not in text and "释能模式" not in text:
            continue
        # 默认空电池栈的提示形如 0/120,000EU-LV级（…）。
        match = re.search(
            rf"0/([\d,]+)EU-[^\n]*?({TIER_ZH_ALT})级", text
        )
        if not match:
            continue
        capacity, tier_name = match.groups()
        loc = locales.get("item/" + item_id) or locales.get("block/" + item_id) or {}
        out.append({
            "id": item_id,
            "name": loc.get("zh_cn", raw.get("name", item_id)),
            "tier": TIER_NAMES.index(tier_name),
            # Long.MAX_VALUE 超过 JS 安全整数，容量保留十进制字符串。
            "capacity": str(number(capacity)),
        })
    return sorted(out, key=lambda row: (row["tier"], int(row["capacity"]), row["id"]))


def transformers(tooltips: dict, locales: dict) -> list[dict]:
    pattern = re.compile(rf"^gtceu:({TIER_ALT})_transformer_(1a|2a|4a|16a)$")
    out = []
    for item_id, raw in tooltips.items():
        match = pattern.match(item_id)
        if not match:
            continue
        tier_key, amp_text = match.groups()
        high_amps = int(amp_text[:-1])
        low_tier = TIER_KEYS.index(tier_key)
        loc = locales.get("block/" + item_id) or locales.get("item/" + item_id) or {}
        out.append({
            "id": item_id,
            "name": loc.get("zh_cn", raw.get("name", item_id)),
            "lowTier": low_tier,
            "highTier": low_tier + 1,
            "highAmps": high_amps,
            "lowAmps": high_amps * 4,
        })
    return sorted(out, key=lambda row: (row["lowTier"], row["highAmps"]))


def reference(value: dict) -> dict:
    if "item" in value:
        return {"item": value["item"]}
    if "tag" in value:
        return {"tag": value["tag"]}
    raise ValueError(f"unsupported ingredient reference: {value}")


def normalize_port(cap: str, side: str, slot: dict) -> dict:
    """只保留可由导出数据直接确认的槽位语义。

    未识别的形状会作为 unsupported 被运行时拒绝，不会悄悄丢弃。
    """

    value = slot.get("value", {})
    chance = {
        "chance": slot.get("chance", 10000),
        "maxChance": slot.get("maxChance", 10000),
        "tierChanceBoost": slot.get("tierChanceBoost", 0),
    }
    if cap == "item":
        if "ingredient" in value and "actualAmount" in value:
            out = {
                "kind": "item",
                "count": value["actualAmount"],
                **reference(value["ingredient"]),
                **chance,
            }
            return out
        elif value.get("type") == "gtceu:circuit":
            return {"kind": "circuit", "configuration": value["configuration"]}
        else:
            # 模具、工具等暂未核定的输入/输出语义。
            return {"kind": "unsupported", "reason": "unrecognized item slot", "raw": value}
    elif cap == "fluid":
        target = value.get("value")
        if isinstance(target, list) and len(target) == 1 and "amount" in value:
            return {
                "kind": "fluid",
                "amount": value["amount"],
                **reference(target[0]),
                **chance,
            }
        return {"kind": "unsupported", "reason": "unrecognized fluid slot", "raw": value}
    return {"kind": "unsupported", "reason": f"unmodeled capability {cap}", "raw": value}


def normalize_recipe(rid: str, raw: dict) -> dict:
    def collect(side: str) -> list[dict]:
        out = []
        for cap, slots in raw.get(side, {}).items():
            for slot in slots:
                normal = normalize_port(cap, side, slot)
                if normal["kind"] in ("item", "fluid"):
                    if side == "inputs":
                        probability = normal.pop("chance")
                        maximum = normal.pop("maxChance")
                        boost = normal.pop("tierChanceBoost")
                        if probability == 0:
                            # 导出器约定：输入 chance=0 表示不消耗的槽位。
                            normal["consumes"] = False
                        elif probability == maximum and boost == 0:
                            normal["consumes"] = True
                        else:
                            # 概率消耗或按机器等级提升的输入不能伪装成必耗/不耗。
                            normal = {
                                "kind": "unsupported",
                                "reason": (
                                    "probabilistic or tier-boosted input "
                                    f"(chance={probability}, maxChance={maximum}, boost={boost})"
                                ),
                                "raw": slot,
                            }
                    else:
                        normal["guaranteed"] = normal["chance"] == normal["maxChance"]
                out.append(normal)
        return out

    tick_inputs = raw.get("tickInputs", {})
    tick_outputs = raw.get("tickOutputs", {})
    eu = sum(int(s["value"]) for s in tick_inputs.get("eu", []))
    eu_out = sum(int(s["value"]) for s in tick_outputs.get("eu", []))
    other_tick_inputs = {k: v for k, v in tick_inputs.items() if k != "eu" and v}
    other_tick_outputs = {k: v for k, v in tick_outputs.items() if k != "eu" and v}
    match = re.search(r"euTier\s*:\s*(-?\d+)", raw.get("nbt", ""))
    return {
        "id": rid,
        "type": raw["type"],
        "duration": raw.get("duration", 0),
        "recipeTier": int(match.group(1)) if match else None,
        "inputs": collect("inputs"),
        "outputs": collect("outputs"),
        "euPerTick": eu,
        "euOutPerTick": eu_out,
        "otherTickInputs": other_tick_inputs,
        "otherTickOutputs": other_tick_outputs,
        "conditions": raw.get("conditions", []),
        "chanceLogic": raw.get("chanceLogic", {}),
        "nbt": raw.get("nbt", ""),
        "raw": raw,
    }


def normalize_handcraft(rid: str, raw: dict) -> dict:
    inputs = []
    stripped_tools = []
    for ingredient in raw.get("ingredients", []):
        if not ingredient:
            continue
        tag = ingredient.get("tag")
        if tag and (tag.startswith("forge:tools/") or tag == "ae2:knife"):
            stripped_tools.append(tag)
            continue
        inputs.append({
            "kind": "item",
            "count": int(ingredient.get("count", 1)),
            **reference(ingredient),
        })
    result = raw.get("result", {})
    return {
        "id": rid,
        "type": raw.get("type"),
        "serializer": raw.get("serializer"),
        "inputs": inputs,
        "outputs": [{
            "kind": "item",
            "item": result.get("item"),
            "count": int(result.get("count", 1)),
        }],
        "strippedTools": stripped_tools,
        "raw": raw,
    }


def port_references(recipe: dict):
    for port in recipe["inputs"] + recipe["outputs"]:
        if "item" in port:
            yield "item", port["item"]
        elif "tag" in port and port.get("kind") == "item":
            yield "item_tag", port["tag"]
        elif "tag" in port and port.get("kind") == "fluid":
            yield "fluid_tag", port["tag"]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--out", type=Path, default=OUTPUT)
    args = parser.parse_args()

    snapshot_dir = args.db.parent
    manifest = json.loads((snapshot_dir / "manifest.json").read_text("utf8"))
    db = sqlite3.connect(args.db)
    db.row_factory = sqlite3.Row

    locales = {
        r["id"]: json.loads(r["data"])
        for r in db.execute("SELECT id,data FROM records WHERE dataset='localized'")
    }
    tooltips = {
        r["id"]: json.loads(r["data"])
        for r in db.execute(
            "SELECT id,data FROM records WHERE dataset='item_text_zh_cn'"
        )
    }
    machines_raw = {
        mid: read_record(db, "machines", mid) for mid in WORLD_MACHINES
    }
    recipes_raw = {
        rid: normalize_recipe(rid, read_record(db, "recipes", rid))
        for rid in WORLD_RECIPES
    }
    handcrafts_raw = {
        rid: normalize_handcraft(rid, read_record(db, "recipes", rid))
        for rid in WORLD_HANDCRAFTS
    }

    wanted_items: set[str] = set()
    wanted_item_tags: set[str] = set()
    wanted_fluid_tags: set[str] = set()
    wanted_items.update(EXTRA_ITEM_IDS)
    for recipe in recipes_raw.values():
        for ref_kind, ref in port_references(recipe):
            if ref_kind == "item":
                wanted_items.add(ref)
            elif ref_kind == "item_tag":
                wanted_item_tags.add(ref)
            elif ref_kind == "fluid_tag":
                wanted_fluid_tags.add(ref)
    for recipe in handcrafts_raw.values():
        for port in recipe["inputs"] + recipe["outputs"]:
            if "item" in port:
                wanted_items.add(port["item"])
            elif "tag" in port:
                wanted_item_tags.add(port["tag"])

    item_tags = {}
    for tid, members in read_jsonl(snapshot_dir / "items_tags.jsonl"):
        if tid in wanted_item_tags:
            item_tags[tid] = list(members)
            wanted_items.update(members)
    fluid_tags = {}
    for tid, members in read_jsonl(snapshot_dir / "fluids_tags.jsonl"):
        if tid in wanted_fluid_tags:
            fluid_tags[tid] = list(members)

    storage_parts_raw = storage_parts(tooltips, locales)
    battery_buffers_raw = battery_buffers(tooltips, locales)
    batteries_raw = batteries(tooltips, locales)
    transformers_raw = transformers(tooltips, locales)

    items = {}
    for iid, data in read_jsonl(snapshot_dir / "items.jsonl"):
        if iid in wanted_items:
            loc = locales.get("item/" + iid) or locales.get("block/" + iid) or {}
            items[iid] = {"stack": data.get("stack", 64), "name": loc.get("zh_cn", iid)}
    # 机器本身若以后作为货物进入仓库，也需要堆叠上限与名称。
    for mid in machines_raw:
        items.setdefault(
            mid, {"stack": 64, "name": locales.get("block/" + mid, {}).get("zh_cn", mid)}
        )

    out = {
        "schema": 1,
        "snapshot": snapshot_dir.name,
        "pack": manifest.get("pack"),
        "mods": manifest.get("mods"),
        "tiers": manifest["tiers"],
        "voltages": manifest["voltages"],
        "recipeVoltages": manifest["recipeVoltages"],
        "items": items,
        "itemTags": item_tags,
        "fluidTags": fluid_tags,
        "storageParts": storage_parts_raw,
        "batteryBuffers": battery_buffers_raw,
        "batteries": batteries_raw,
        "transformers": transformers_raw,
        "machines": {},
        "recipes": recipes_raw,
        "handcrafts": handcrafts_raw,
    }
    for mid, raw in machines_raw.items():
        tip_lines = tooltips.get(mid, {}).get("tooltip", [])
        plain_tip = [plain(line) for line in tip_lines]
        electric = any(
            not raw.get("multiblock", False)
            and re.match(r"^输入电压[：:]", line)
            and "EU/t" in line
            for line in plain_tip
        )
        out["machines"][mid] = {
            "id": mid,
            "name": locales.get("block/" + mid, {}).get("zh_cn", mid),
            "tier": raw.get("tier"),
            "multiblock": raw.get("multiblock", False),
            "types": raw.get("types", []),
            "tooltip": tip_lines,
            "electric": electric,
        }

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(
        json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf8"
    )
    print(
        f"wrote {args.out} · {len(out['recipes'])} recipes · "
        f"{len(out['machines'])} machines · {len(items)} items · "
        f"{len(storage_parts_raw)} storage parts · {len(battery_buffers_raw)} buffers · "
        f"{len(batteries_raw)} batteries · {len(transformers_raw)} transformers · "
        f"{len(handcrafts_raw)} handcrafts"
    )


if __name__ == "__main__":
    main()
