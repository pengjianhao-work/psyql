"""把《贸大学子校园心理问答 100 例（修订版）》docx 转成 RAG 知识库 JSON。

产出：PsyQA/server/data/campus_qa_dataset.json
结构：{ instruction, knowledge: [{ question, answer, tags }] }

说明：
- 只做结构化与打标签，不改写原文措辞。
- 按板块映射问题类别（ProblemCategory），按关键词推断情绪（EmotionType），
  并给出通用干预类型（interventionTypes），与 mental_dataset.json 保持一致的值域。
"""

import json
import re
import zipfile
import html
from pathlib import Path

DOCX = Path(
    r'c:\Users\Administrator\.trae-cn\attachments\6af3d5800df4fa44816f8c4b'
    r'\47d4ff0e-c993-4548-a7de-225be36bbd70_f389e107-4ea3-49c5-9d07-e45262294cf0_贸大学子校园心理问答100例_最终版.docx'
)
OUT = Path(r'D:\Users\Administrator\Documents\GitHub\psyql\psyql\psyql\PsyQA\server\data\campus_qa_dataset.json')

SECTIONS = {
    '学业与考试压力': 'academic_stress',
    '宿舍关系与作息': 'interpersonal',
    '人际与社交': 'interpersonal',
    '恋爱情感': 'romantic_relationship',
    '职业与未来': 'career_future',
    '自我与情绪': 'emotion_regulation',
    '家庭与经济': 'family_relationship',
    '适应与成长': 'self_identity',
}

# 个别题号需要更精确的类别（覆盖板块默认值）
NUMBER_OVERRIDE = {
    81: ['self_identity'], 82: ['self_identity'], 83: ['body_image'], 84: ['body_image'],
    85: ['self_identity'], 90: ['self_identity'], 97: ['self_identity'], 98: ['interpersonal'],
    99: ['self_identity'], 100: ['self_identity'],
}

# 类别 -> 干预类型
INTERVENTIONS = {
    'academic_stress': ['cbt', 'behavioral', 'motivational_interview'],
    'interpersonal': ['interpersonal', 'boundary', 'supportive'],
    'romantic_relationship': ['interpersonal', 'boundary', 'supportive'],
    'career_future': ['motivational_interview', 'cbt', 'supportive'],
    'emotion_regulation': ['cbt', 'mindfulness', 'behavioral'],
    'self_identity': ['supportive', 'cbt', 'mindfulness'],
    'body_image': ['cbt', 'supportive', 'mindfulness'],
    'family_relationship': ['interpersonal', 'supportive', 'boundary'],
}

EMOTION_KEYWORDS = {
    'sad': ['难过', '伤心', '失落', '沮丧', '失望', '绝望', '无助', '悲伤', '痛苦', '想哭', '低落', '委屈'],
    'anxious': ['焦虑', '紧张', '担心', '害怕', '恐惧', '不安', '压力', '忧虑', '着急', '心慌', '睡不着', '失眠'],
    'angry': ['生气', '愤怒', '恼火', '不满', '怨恨', '讨厌', '烦躁', '发火', '气'],
    'lonely': ['孤独', '寂寞', '孤单', '没人理解', '孤立', '疏远', '没人陪', '没朋友'],
    'confused': ['迷茫', '困惑', '不知所措', '不清楚', '不知道', '纠结'],
    'frustrated': ['挫败', '泄气', '无奈', '力不从心', '做不好', '学不会', '撑不住'],
    'guilty': ['内疚', '自责', '愧疚', '对不起', '羞耻', '丢人', '尴尬'],
    'shameful': ['羞耻', '丢人', '尴尬', '没脸', '羞'],
}


def extract_paragraphs(docx_path: Path) -> list[str]:
    xml = zipfile.ZipFile(docx_path).read('word/document.xml').decode('utf-8')
    paras = re.findall(r'<w:p[ >].*?</w:p>', xml, re.S)
    out = []
    for para in paras:
        t = html.unescape(''.join(re.findall(r'<w:t[^>]*>(.*?)</w:t>', para, re.S))).strip()
        if t:
            out.append(t)
    return out


def infer_emotions(text: str) -> list[str]:
    scored = []
    for emo, kws in EMOTION_KEYWORDS.items():
        n = sum(text.count(k) for k in kws)
        if n:
            scored.append((n, emo))
    scored.sort(reverse=True)
    picked = [e for _, e in scored[:2]]
    return picked or ['neutral']


def build() -> dict:
    paras = extract_paragraphs(DOCX)
    knowledge = []
    current_section = None
    current_q_num = None
    for line in paras:
        if line in SECTIONS:
            current_section = line
            continue
        m = re.match(r'^(\d{1,3})[.、]\s*(.+)$', line)
        if m and current_section:
            num = int(m.group(1))
            question = m.group(2).strip()
            knowledge.append({'num': num, 'question': question, 'answer': '', 'section': current_section})
            current_q_num = num
            continue
        if line.startswith('解答：') and knowledge:
            answer = line[len('解答：'):].strip()
            knowledge[-1]['answer'] = answer
            continue
        if current_q_num and not knowledge[-1]['answer'] and not line.startswith('解答'):
            # 问题标题被拆到多段时续接
            if knowledge[-1]['question'] and len(line) < 60:
                knowledge[-1]['question'] += line

    items = []
    for k in knowledge:
        if not k['question'] or not k['answer']:
            continue
        default_cat = SECTIONS[k['section']]
        problems = NUMBER_OVERRIDE.get(k['num'], [default_cat])
        text = f"{k['question']} {k['answer']}"
        items.append({
            'question': k['question'],
            'answer': k['answer'],
            'tags': {
                'problems': problems,
                'emotions': infer_emotions(text),
                'interventionTypes': INTERVENTIONS.get(problems[0], ['supportive']),
            },
        })

    data = {
        'instruction': (
            '以下为贸大学子常见心理困扰的参考回答。回应时应先共情、再解释可能机制、'
            '给出可操作的下一步，结合贸大校园语境，但当前作品不作诊断、不开药，'
            '涉及危机时引导联系学校心理中心或全国心理援助热线 400-161-9995。'
        ),
        'knowledge': items,
    }
    return data


if __name__ == '__main__':
    data = build()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    print('写入:', OUT)
    print('条目数:', len(data['knowledge']))
    nums = sorted(k['num'] for k in [])  # noqa
    from collections import Counter
    print('类别分布:', Counter(i['tags']['problems'][0] for i in data['knowledge']))
    print('样例:', json.dumps(data['knowledge'][0], ensure_ascii=False)[:300])
    print('样例88:', json.dumps(data['knowledge'][-13], ensure_ascii=False)[:200])
