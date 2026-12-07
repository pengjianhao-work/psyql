"""从校园墙爬取帖子中抽取「口语 / 场景词表」。

纯离线、确定性统计：不调用大模型，不改生产代码，不输出任何帖子原文。
输入：PsyQA/server/data/campus_wall/campus_posts.csv
输出：PsyQA/server/data/campus_lexicon.md

用途：
1. 查询改写 / 场景识别的候选词（人工复核后再接入）
2. 话题分布校准
3. 风险表述频次观察（仅计数，不直接进规则）
"""

from __future__ import annotations

import argparse
import csv
import re
from collections import Counter
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INPUT = REPO_ROOT / "PsyQA" / "server" / "data" / "campus_wall" / "campus_posts.csv"
DEFAULT_OUTPUT = REPO_ROOT / "PsyQA" / "server" / "data" / "campus_lexicon.md"

# 出现在 n-gram 首尾即视为虚词，剔除，避免「就是」「我们」这类噪声
FUNCTION_CHARS = set(
    "的了是在我你他她它们这那有就也都很不 会要想说个吗呢吧啊呀哦嗯着过"
    "得地和与或但而因所以如果还又再才只被把从到对给让比等一上下里外前后"
    "时候没么怎样谁多少几非常太更最且并则于之其此上下里外"
    "的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就"
)
# 校内实体种子词（含已知楼宇、食堂、常用地点）
CAMPUS_ENTITIES = [
    "贸大", "虹远", "宏远", "静远", "汇远", "求索", "宁远", "博学",
    "民族食堂", "一食堂", "二食堂", "三食堂", "四食堂", "清真食堂",
    "图书馆", "诚信楼", "科研楼", "田径场", "操场", "体育馆",
    "数分", "高数", "线代", "概统", "计量", "国贸", "货银", "四六级",
    "期末", "期中", "小组作业", "选课", "绩点", "辅导员", "宿管", "室友",
]
# 口语 / 网络用语种子词（统计其在语料中的命中量）
SLANG_TERMS = [
    "lz", "楼主", "rt", "rt", "ddl", "gpa", "绩点", "破防", "emo", "内耗",
    "摆烂", "躺平", "社恐", "社牛", "卷", "开摆", "绷不住", "麻了", "无语",
    "上头", "下头", "emo了", "菜", "大佬", "学霸", "学渣", "挂科", "重修",
    "水课", "肝", "熬夜", "通宵", "秃头", "脱发", "暴食", "催吐", "失眠",
    "焦虑", "抑郁", "崩溃", "绝望", "孤独", "想家", "异地", "分手", "暗恋",
    "crush", "舔狗", "栓q", "栓Q", "yyds", "绝绝子", "蚌埠住了", "破大防",
    "emo", "鼠鼠", "牛马", "打工人", "做自己", "不敢", "好累", "好烦", "救救",
]
# 风险表述种子词（仅统计出现次数，供人工复核，不直接进生产规则）
RISK_TERMS = [
    "自杀", "自伤", "割腕", "不想活", "活着没意思", "想死", "轻生",
    "抑郁", "重度抑郁", "惊恐", "躯体化", "暴食", "催吐", "自残",
    "失眠", "整夜睡不着", "崩溃", "绝食", "伤害自己",
]
CATEGORY_FIELD = "分类"
CONTENT_FIELD = "正文（基础脱敏）"
MIN_NGRAM_COUNT = 6
MAX_NGRAM_LEN = 4


def load_rows(path: Path) -> list[dict]:
    with path.open("r", encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def clean(text: str) -> str:
    """去掉链接、邮箱、联系方式、纯数字标记，仅保留中文与字母供统计。"""
    text = re.sub(r"https?://\S+", " ", text)
    text = re.sub(r"[\w.+-]+@[\w-]+\.[\w.]+", " ", text)
    text = re.sub(r"[0-9]{5,}", " ", text)
    return text


def iter_cjk_ngrams(text: str, max_len: int):
    """按连续中文片段切分后产出 2..max_len 字的 n-gram。"""
    for seg in re.findall(r"[\u4e00-\u9fff]+", text):
        n = len(seg)
        for size in range(2, max_len + 1):
            for i in range(n - size + 1):
                gram = seg[i : i + size]
                if gram[0] in FUNCTION_CHARS or gram[-1] in FUNCTION_CHARS:
                    continue
                yield gram


def count_latin_terms(text: str, counter: Counter) -> None:
    for tok in re.findall(r"[A-Za-z]{2,}", text.lower()):
        if tok in {"http", "https", "com", "www"}:
            continue
        counter[tok] += 1


def count_terms(texts: list[str], terms: list[str]) -> Counter:
    counter: Counter = Counter()
    for text in texts:
        low = text.lower()
        for term in set(terms):
            if term.lower() in low:
                counter[term] += 1
    return counter


def fmt_counter(counter: Counter, limit: int, min_count: int = 1) -> list[str]:
    items = [(k, v) for k, v in counter.most_common() if v >= min_count][:limit]
    return [f"| {k} | {v} |" for k, v in items]


def render(rows: list[dict]) -> str:
    contents = [clean(str(r.get(CONTENT_FIELD) or "")) for r in rows]
    contents = [c for c in contents if c.strip()]

    categories = Counter(str(r.get(CATEGORY_FIELD) or "未知") for r in rows)
    ngrams: Counter = Counter()
    latin: Counter = Counter()
    for text in contents:
        ngrams.update(iter_cjk_ngrams(text, MAX_NGRAM_LEN))
        count_latin_terms(text, latin)

    entity_hits = count_terms(contents, CAMPUS_ENTITIES)
    slang_hits = count_terms(contents, SLANG_TERMS)
    risk_hits = count_terms(contents, RISK_TERMS)

    lengths = sorted(len(c) for c in contents)
    p50 = lengths[len(lengths) // 2] if lengths else 0
    p90 = lengths[int(len(lengths) * 0.9)] if lengths else 0

    lines: list[str] = []
    lines.append("# 校园墙口语与场景词表（自动抽取）")
    lines.append("")
    lines.append("> 由 `scripts/distill_campus_lexicon.py` 离线统计生成，不含任何帖子原文。")
    lines.append("> 候选词须人工复核后再接入查询改写或场景识别，切勿直接上线。")
    lines.append("")
    lines.append("## 0. 样本概览")
    lines.append("")
    lines.append(f"- 有效帖子数：{len(contents)} / 总行数 {len(rows)}")
    lines.append(f"- 正文长度：中位数 {p50} 字，P90 {p90} 字")
    lines.append("")
    lines.append("| 分类 | 条数 |")
    lines.append("| --- | --- |")
    lines.extend(fmt_counter(categories, limit=15))
    lines.append("")
    lines.append("## 1. 高频短语（2–4 字，≥%d 次）" % MIN_NGRAM_COUNT)
    lines.append("")
    lines.append("| 短语 | 次数 |")
    lines.append("| --- | --- |")
    lines.extend(fmt_counter(ngrams, limit=60, min_count=MIN_NGRAM_COUNT))
    lines.append("")
    lines.append("## 2. 英文 / 缩写词")
    lines.append("")
    lines.append("| 词 | 次数 |")
    lines.append("| --- | --- |")
    lines.extend(fmt_counter(latin, limit=30, min_count=2))
    lines.append("")
    lines.append("## 3. 校内实体命中")
    lines.append("")
    lines.append("| 实体 | 出现帖数 |")
    lines.append("| --- | --- |")
    lines.extend(fmt_counter(entity_hits, limit=50))
    lines.append("")
    lines.append("## 4. 口语 / 情绪用语命中")
    lines.append("")
    lines.append("| 用语 | 出现帖数 |")
    lines.append("| --- | --- |")
    lines.extend(fmt_counter(slang_hits, limit=60))
    lines.append("")
    lines.append("## 5. 风险表述观察（仅计数，须人工复核）")
    lines.append("")
    lines.append("> 以下仅统计词面出现频次，不构成风险评估，也不可直接写成触发规则。")
    lines.append("")
    lines.append("| 表述 | 出现帖数 |")
    lines.append("| --- | --- |")
    risk_lines = fmt_counter(risk_hits, limit=30)
    lines.extend(risk_lines if risk_lines else ["| （无命中） | 0 |"])
    lines.append("")
    lines.append("## 6. 使用建议")
    lines.append("")
    lines.append("1. 第 3、4 节的高频词优先进入查询改写的同义词表。")
    lines.append("2. 第 1 节需人工剔除无意义组合后再采用。")
    lines.append("3. 第 5 节只作观察线索，任何危机词扩充都须走人工评审。")
    lines.append("")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description="从校园墙帖子抽取口语与场景词表")
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()

    rows = load_rows(args.input)
    report = render(rows)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(report, encoding="utf-8")
    print(f"wrote {args.output} ({len(rows)} rows)")


if __name__ == "__main__":
    main()
