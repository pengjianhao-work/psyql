"""从 100 例贸大校园心理问答中提炼「回答风格档案」。

纯离线、确定性抽取：不调用大模型，不修改生产代码。
输出：PsyQA/server/data/campus_style_profile.md
"""

from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DATASET = REPO_ROOT / "PsyQA" / "server" / "data" / "campus_qa_dataset.json"
TARGET = REPO_ROOT / "PsyQA" / "server" / "data" / "campus_style_profile.md"

ANCHORS = [
    "贸大", "数分", "高数", "线代", "概统", "计量", "国贸", "货银",
    "四六级", "期末", "小组作业", "ddl", "熄灯", "宿舍", "室友",
    "虹远", "宏远", "静远", "汇远", "求索", "宁远", "博学", "宿管", "辅导员",
]

PATTERN_RULES = {
    "拆解式判断（不是X而是Y）": r"不是[^。；，]{1,18}(?:而是|，是)",
    "归因式提问（先做/先看/先分清）": r"先(?:做|看|分清|把|弄|问)",
    "分步骤（第一步/第二步）": r"第[一二三四]步",
    "正常化（普遍/很正常/难免）": r"普遍|很正常|难免|常见",
    "去病耻（不是你的错/不是你笨）": r"不是你的错|不是你笨|不是你不够好|不代表你",
    "机制解释（核心往往不是…而是）": r"核心(?:往往)?不是|本质(?:上)?是|其实是",
    "微步骤（今晚/每天/先只）": r"今晚|每天|先只|只做|只弄懂",
    "求助引导（如果…可以找）": r"如果[^。]{0,30}(?:可以|建议)[^。]{0,30}(?:找|联系|求助)",
}

STOP_TOPICS = ["楼主", "题主", "层主", "楼楼"]


def split_sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[。！？；])|\n+", text)
    return [p.strip() for p in parts if len(p.strip()) >= 8]


def pick(sentences: list[str], pattern: str, limit: int) -> list[str]:
    seen, out = set(), []
    for s in sentences:
        if not re.search(pattern, s):
            continue
        key = s[:24]
        if key in seen:
            continue
        seen.add(key)
        out.append(s)
        if len(out) >= limit:
            break
    return out


def main() -> None:
    data = json.loads(DATASET.read_text(encoding="utf-8"))
    items = data["knowledge"]
    answers = [str(it.get("answer") or "") for it in items]
    questions = [str(it.get("question") or "") for it in items]
    all_sentences = [s for a in answers for s in split_sentences(a)]

    lengths = [len(a) for a in answers]
    anchor_counter = Counter()
    for a in answers:
        for word in ANCHORS:
            anchor_counter[word] += a.count(word)

    pattern_hits = {}
    for name, rule in PATTERN_RULES.items():
        pattern_hits[name] = sum(1 for a in answers if re.search(rule, a))

    # 每条回答的建议条数：以「；」或「第一步/第二步」粗略估计
    advice_counts = [len(re.findall(r"第[一二三四]步", a)) or a.count("；") + 1 for a in answers]
    bad_words = [w for w in STOP_TOPICS if any(w in a for a in answers)]

    opener_samples = []
    for a in answers:
        first = split_sentences(a)
        if first:
            opener_samples.append(first[0][:60])
        if len(opener_samples) >= 6:
            break

    empathy_examples = pick(all_sentences, r"普遍|很正常|难免|不是你的错|不是你笨|不是你不够好", 6)
    mechanism_examples = pick(all_sentences, r"核心(?:往往)?不是|本质(?:上)?是|其实是|往往不是", 5)
    microstep_examples = pick(all_sentences, r"今晚|每天|先只|只做|只弄懂", 6)
    closing_examples = pick(all_sentences, r"如果[^。]{0,30}(?:可以|建议)[^。]{0,30}(?:找|联系|求助)", 4)

    top_anchors = [f"{w}（{c}）" for w, c in anchor_counter.most_common(14) if c > 0]

    lines = [
        "# 贸大心理支持回答风格档案（从 100 例蒸馏）",
        "",
        "> 由 `scripts/distill_style_profile.py` 从 `campus_qa_dataset.json` 离线抽取，确定性生成，未调用大模型。",
        f"> 语料：{len(items)} 条问答；回答平均 {sum(lengths) // len(lengths)} 字（{min(lengths)}–{max(lengths)} 字）。",
        "",
        "## 1. 语气与关系定位",
        "",
        "- 平等的「你」，像熟悉的学长/学姐或辅导员面对面说话，不用敬语，不居高临下。",
        "- 先接住情绪，再解释机制，最后给可执行的下一步；三段之间不写小标题，直接自然过渡。",
        "- 不诊断、不开药、不贴标签；不确定时直说并建议找专业人士。",
        "",
        "## 2. 开场方式",
        "",
        "- 第一句直接回应「这件事为什么难」，不复述用户原话，不写「我理解你的感受」这类空话。",
        "- 常见开场是「把两件事分开看」或「先承认这件事确实不容易」。",
        "",
        "代表性开场：",
    ]
    lines += [f"- {s}" for s in opener_samples]
    lines += [
        "",
        "## 3. 共情与正常化句式",
        "",
        "把感受放进「很多人都会这样」的框架里，降低羞耻感，而不是简单安慰。",
        "",
    ]
    lines += [f"- {s}" for s in empathy_examples]
    lines += [
        "",
        "## 4. 机制解释句式",
        "",
        "用一句可验证的判断解释「为什么会这样」，避免空泛归因。",
        "",
    ]
    lines += [f"- {s}" for s in mechanism_examples]
    lines += [
        "",
        "## 5. 建议的写法",
        "",
        "- 建议是「动作 + 数量 + 时间点」，例如「每天只攻一个题型」「睡前 10 分钟过一遍要点」。",
        "- 允许出现 2–4 个步骤，但每一步都要短、能当天做，不写宏大计划。",
        "- 涉及人际时，给一句可以直接照着说的话，并注明说给谁听。",
        "",
        "微步骤示例：",
    ]
    lines += [f"- {s}" for s in microstep_examples]
    lines += [
        "",
        "## 6. 贸大锚点词频",
        "",
        "回答里自然出现下列校内词时，代入感最强；但只在用户确实提到相关场景时使用。",
        "",
        "、".join(top_anchors) if top_anchors else "（无）",
        "",
        "## 7. 收尾方式",
        "",
        "- 结尾落到「如果持续多久 / 影响到什么程度，就去找谁」，给出具体求助路径。",
        "- 不喊口号，不写「加油你可以的」。",
        "",
    ]
    lines += [f"- {s}" for s in closing_examples]
    lines += [
        "",
        "## 8. 结构与长度基线",
        "",
        f"- 平均 {sum(lengths) // len(lengths)} 字，最短 {min(lengths)} 字，最长 {max(lengths)} 字。",
        f"- 建议条数估计：平均 {sum(advice_counts) / len(advice_counts):.1f} 条（按步骤/分号粗估）。",
        f"- 违禁称呼检查：{'发现 ' + '、'.join(bad_words) if bad_words else '未出现「楼主/题主/层主」等论坛称呼'}。",
        "",
        "## 9. 高频结构信号（命中该句式的回答条数 / 100）",
        "",
    ]
    for name, count in sorted(pattern_hits.items(), key=lambda kv: -kv[1]):
        lines.append(f"- {name}：{count} 条")

    lines += [
        "",
        "## 10. 使用方式（demo）",
        "",
        "把本文件第 1–7 节压缩成 300 字以内的「风格约束块」注入 system prompt，",
        "不改动现有 RAG 与安全逻辑，仅替换/补充语气与结构描述。",
    ]

    TARGET.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"已生成：{TARGET}")
    print(f"语料 {len(items)} 条，平均 {sum(lengths) // len(lengths)} 字")
    print("锚点词频 top:", "、".join(top_anchors[:8]))
    print("结构信号:", dict(sorted(pattern_hits.items(), key=lambda kv: -kv[1])))


if __name__ == "__main__":
    main()
