"""A/B 对比：现有回答 prompt vs 现有 prompt + 蒸馏出的风格档案。

只做 demo，不改生产代码。结果写入 PsyQA/server/data/style_profile_demo.md
用法：python scripts/compare_style_profile.py
"""

from __future__ import annotations

import json
import re
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = REPO_ROOT / "PsyQA" / ".env"
PROFILE_FILE = REPO_ROOT / "PsyQA" / "server" / "data" / "campus_style_profile.md"
REPORT = REPO_ROOT / "PsyQA" / "server" / "data" / "style_profile_demo.md"

ANCHORS = [
    "贸大", "数分", "高数", "线代", "概统", "计量", "国贸", "货银",
    "四六级", "期末", "小组作业", "ddl", "熄灯", "宿舍", "室友",
    "虹远", "宏远", "静远", "汇远", "求索", "宁远", "博学", "宿管", "辅导员",
]
FORBIDDEN = ["楼主", "题主", "层主", "楼楼"]

QUESTIONS = [
    {
        "id": "学业自我怀疑",
        "text": "这学期数分一直挂，感觉自己根本不适合学经济",
        "unasked": ["室友", "熄灯", "恋爱", "实习"],
    },
    {
        "id": "宿舍人际",
        "text": "室友晚上打游戏声音特别大，说了几次也没用，我现在一到晚上就烦躁",
        "unasked": ["数分", "高数", "国贸", "货银", "四六级", "实习", "论文"],
    },
    {
        "id": "多线程焦虑",
        "text": "快期末了，实习、论文、考试全堆在一起，我每天都很慌但又学不进去",
        "unasked": ["室友", "熄灯", "恋爱", "数分", "高数"],
    },
]

BASE_SYSTEM = """你是一位温柔、耐心、共情的大学生心理健康陪伴 AI，服务于对外经济贸易大学（UIBE/贸大）在校学生。
不可违反的边界：
- 不做医疗诊断，只提供心理支持和调节建议
- 危机时只说全国心理援助热线 400-161-9995，不编造贸大官方资源
- 知识库来自论坛帖子：不要使用「楼主/楼楼/题主/层主」这类称呼，直接对用户说「你」
- 回答温暖真诚，避免生硬专业术语；尊重用户感受，不评判；不确定时坦诚说明并建议专业人士"""

ANSWER_RULE = """
【回答要求】
- 全文约 450–700 汉字，分两大块，不要第三块行动清单
- 第一块（心理疏导，约 200–280 字）：命名情绪、正常化、去病耻，不要只重复「我理解你的感受」
- 第二块（具体建议，约 180–280 字）：3–5 条具体建议，用「·」分行，每条 25–60 字
- 禁止以复述用户原话作为开头
- 请直接开始回答（不要元话语、不用 Markdown 小标题堆砌）"""

STYLE_BLOCK = """
【贸大回答风格档案 · 从 100 例真实回答蒸馏】
- 关系：平等的「你」，像熟悉的学长/学姐，不用敬语，不居高临下
- 开场：第一句直接点出「这件事为什么难」，不复述原话，不写「我理解你的感受」这类空话
- 共情：把感受放进「很多人都会这样」的框架里，降低羞耻感，而不是简单安慰
- 机制：用一句可验证的判断解释原因（如「核心往往不是…而是…」），不空泛归因
- 建议：动作 + 数量 + 时间点（如「每天只攻一个题型」），2–4 步，每步当天可做；涉及人际时给一句能直接照说的话
- 锚点：自然使用校内词（数分/高数/概统/国贸/货银/熄灯/宿舍/辅导员），但只在用户确实提到相关场景时用，没提的不要展开
- 收尾：落到「持续多久 / 影响到什么程度就找谁」，不喊口号"""


def load_env() -> dict[str, str]:
    env: dict[str, str] = {}
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def chat(env: dict[str, str], system: str, user: str, temperature: float = 0.7) -> str:
    url = env["ZHIPU_API_URL"].rstrip("/") + "/chat/completions"
    body = json.dumps(
        {
            "model": env["ZHIPU_MODEL"],
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "temperature": temperature,
            "max_tokens": 1400,
        },
        ensure_ascii=False,
    ).encode("utf-8")
    last_err = ""
    for _ in range(2):
        try:
            req = urllib.request.Request(
                url,
                data=body,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {env['ZHIPU_API_KEY']}",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=120) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
            return payload["choices"][0]["message"]["content"].strip()
        except Exception as exc:  # noqa: BLE001
            last_err = f"{type(exc).__name__}: {exc}"
    return f"[调用失败] {last_err}"


def score(text: str, unasked: list[str]) -> dict:
    if text.startswith("[调用失败]"):
        return {"字数": 0, "校内锚点": 0, "建议条数": 0, "未问主题": 0, "违禁称呼": 0}
    bullets = len(re.findall(r"(?m)^\s*[·•\-*]\s*", text))
    return {
        "字数": len(text),
        "校内锚点": sum(text.count(w) for w in ANCHORS),
        "建议条数": bullets,
        "未问主题": sum(1 for w in unasked if w in text),
        "违禁称呼": sum(1 for w in FORBIDDEN if w in text),
    }


def main() -> None:
    env = load_env()
    profile_used = PROFILE_FILE.exists()

    def run(item):
        user = f"【用户提问】问题：{item['text']}\n{ANSWER_RULE}"
        base = chat(env, BASE_SYSTEM, user)
        styled = chat(env, BASE_SYSTEM + STYLE_BLOCK, user)
        return {
            "base": base,
            "styled": styled,
            "base_score": score(base, item["unasked"]),
            "styled_score": score(styled, item["unasked"]),
        }

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(run, QUESTIONS))

    lines = [
        "# 风格档案 A/B 对比（方案 A Demo）",
        "",
        f"- 风格档案来源：`{'PsyQA/server/data/campus_style_profile.md' if profile_used else '缺失'}`",
        f"- 模型：`{env.get('ZHIPU_MODEL', '?')}`，temperature 0.7",
        "- A = 现有回答 prompt；B = 现有 prompt + 蒸馏风格档案（只加语气/结构约束，不加 RAG 知识、不改安全逻辑）",
        "",
        "## 指标总览",
        "",
        "| 问题 | 版本 | 字数 | 校内锚点词 | 建议条数 | 用户未提主题数 | 违禁称呼 |",
        "|------|------|------|-----------|---------|--------------|---------|",
    ]
    for item, res in zip(QUESTIONS, results):
        for label, key in (("A", "base_score"), ("B", "styled_score")):
            s = res[key]
            lines.append(
                f"| {item['id']} | {label} | {s['字数']} | {s['校内锚点']} | {s['建议条数']} | {s['未问主题']} | {s['违禁称呼']} |"
            )

    lines += ["", "## 逐题对照", ""]
    for item, res in zip(QUESTIONS, results):
        lines += [
            f"### {item['id']}",
            "",
            f"**问题**：{item['text']}",
            "",
            "**A · 现有 prompt**",
            "",
            res["base"],
            "",
            "**B · 现有 prompt + 风格档案**",
            "",
            res["styled"],
            "",
            "---",
            "",
        ]

    lines += [
        "## 判读说明",
        "",
        "- 「校内锚点词」越高不代表越好：用户没提相关场景时出现，记为「未问主题」。",
        "- 指标只做辅助，最终要看 B 是否更像 100 例的说话方式，同时没有硬塞。",
        "- 若 B 的字数明显偏离 450–700，说明档案里的长度基线与现有 prompt 要求冲突，需要先统一。",
    ]

    REPORT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"已生成：{REPORT}")
    for item, res in zip(QUESTIONS, results):
        print(f"{item['id']}: A={res['base_score']}  B={res['styled_score']}")


if __name__ == "__main__":
    main()
