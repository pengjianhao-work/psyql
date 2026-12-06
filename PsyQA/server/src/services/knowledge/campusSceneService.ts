// 贸大校园场景卡：从校园墙匿名归纳中提炼出的典型处境
// 数据来源：PsyQA/server/data/campus_wall/campus_posts.csv（已脱敏）
//
// 设计原则：
// - 不引用原始帖子、缩写人名、帖子 id
// - 不编造任何贸大官方资源（心理中心地址、校医室等都不说）
// - 可以用校内宿舍名、活动名、课程名让回答有代入感
// - 高风险/危机内容不会进入这些归纳卡（走 emotionService 里的安全路径）

export type CampusSceneId =
  | 'course'
  | 'exam'
  | 'career'
  | 'dorm'
  | 'romance'
  | 'interpersonal';

export interface CampusScene {
  id: CampusSceneId;
  /** 简短标题，用于调试日志 */
  label: string;
  /** 1-2 段匿名归纳的典型处境，注入到 Prompt 里 */
  summary: string;
  /** 专属 few-shot 开头示例，用校内元素锚定场景，放在 Prompt 末尾强制模型遵循 */
  openingExamples: string[];
}

// 数据来源：PsyQA/server/data/campus_wall/campus_posts.csv（803 条帖子中筛选出 40 条真正和心理困扰相关的）
// 只保留：自我否定、情绪崩溃、迷茫焦虑、睡眠困扰、关系孤独、学业/职业压力、恋爱矛盾
// 不包含：校园八卦（服风、刷牙溅水、宿舍调酒等与心理健康无关的内容）

const CAMPUS_SCENES: Record<CampusSceneId, CampusScene> = {
  course: {
    id: 'course',
    label: '选课与学业',
    summary:
      '真实心理困扰：请假了但老师点名→怕被误解故意找借口、怕影响平时分；畏惧经济类/数学类课程→计量期中作业连要求都看不懂、看到数字就烦；数分学得崩溃→怀疑自己真的学得会吗；必修学分焦虑→大四还剩一学期能顺利毕业吗。',
    openingExamples: [
      '「好怕老师觉得我是故意找借口，明明真的身体不舒服请假」',
      '「每天学数分学得好崩溃，真的有人学得会吗」'
    ]
  },
  exam: {
    id: 'exam',
    label: '考试与睡眠',
    summary:
      '真实心理困扰：结课周/考试周同时撞上雷霆小组作业、期中作业、论文、小测→根本学不过来；高数写得绝望；天气太冷不想起床→ddl 和期末都被放生→再来不及了；熬夜复习→睡眠完全被打乱→室友打呼噜翻来覆去几小时；担心挂科、担心英语听力过不了。',
    openingExamples: [
      '「结课周撞考试周，还有一堆小组作业论文小测根本学不过来」',
      '「室友打呼噜打了几个小时，我躺床上翻来覆去干瞪眼」'
    ]
  },
  career: {
    id: 'career',
    label: '实习与职业',
    summary:
      '真实心理困扰：大一自我怀疑——高考超常发挥来贸大，身边都是重点高中基础好的，感觉自己笨、摆烂习惯、不爱学习、高数听不懂；保研卷不过身边人、考研太辛苦不想考、家里支持留学但要申请好大学也需要好成绩；每天卷学习卷社会实践卷志愿卷实习还要卷六级教资→好累、不知道意义在哪、感觉人生没好好享乐；用 AI agent 分担工作反而专注力下降。',
    openingExamples: [
      '「大一感觉好迷茫，高考超常发挥来的，身边人都是重点高中来的」',
      '「每天卷这卷那，感觉人生根本没好好享乐，好不值得」'
    ]
  },
  dorm: {
    id: 'dorm',
    label: '宿舍关系',
    summary:
      '真实心理困扰：室友打呼噜→绝望→三秒雷霆之声→翻来覆去几小时干瞪眼→第二天还有早八→"我真的不活了"；虹远楼道说话哈哈大笑→被吵到休息→愤怒。',
    openingExamples: [
      '「室友打呼噜打了几个小时，我真的绝望了」',
      '「虹远楼道说话哈哈大笑，我在宿舍里气得想骂」'
    ]
  },
  romance: {
    id: 'romance',
    label: '恋爱困扰',
    summary:
      '真实心理困扰：无付出无 deep talk 只有欲望→难受→这不是我想要的恋爱→想要灵魂共鸣；既想谈恋爱又怕遇到不对的人→浪费心气和时间→好矛盾。',
    openingExamples: [
      '「既想谈恋爱又怕遇到不对的人，浪费自己的心气和时间」',
      '「deep talk 比仪式感重要，但对方好像只有欲望」'
    ]
  },
  interpersonal: {
    id: 'interpersonal',
    label: '人际矛盾',
    summary:
      '真实心理困扰：难过的时候没有一个可以依靠的人→"怎么就把生活过成这样了"；想庆祝生日但没有固定小群体→谁都能玩但都不是特别熟→不知道该请谁；组队发帖没人鸟；对自己太苛责/太放任的矛盾——"成绩跟一坨一样差，根本学不进去，一想到还活着就很不容易了"；刷校园墙有感→好多人没朋友没家人没自己的事做→只能在评论区阴阳怪气获得关注。',
    openingExamples: [
      '「好伤心，难过的时候没有一个可以依靠的人」',
      '「想庆祝生日但没有固定小群体，谁都能玩但都不是特别熟」'
    ]
  }
};

const VALID_SCENE_IDS = new Set<string>(Object.keys(CAMPUS_SCENES));

export function isValidCampusSceneId(id: unknown): id is CampusSceneId {
  return typeof id === 'string' && VALID_SCENE_IDS.has(id);
}

export function getCampusScene(id: CampusSceneId | string | undefined | null): CampusScene | null {
  if (!isValidCampusSceneId(id)) return null;
  return CAMPUS_SCENES[id];
}

/** 拼成一段可直接注入 LLM Prompt 的校园场景上下文（放在回答要求区，紧挨着生成前） */
export function buildCampusScenePromptBlock(scene: CampusScene | null): string {
  if (!scene) return '';
  const anchorHint = scene.summary;
  const examples = scene.openingExamples.map((e) => `· ${e}`).join('\n');
  return `
[CAM_SCENE_MARKER_2026]
【校内场景参考 · 仅供参考，绝不硬塞】
当前用户可能在「${scene.label}」的困扰里。你服务于对外经济贸易大学在校学生。
用户问题如果确实和下面这些校内元素沾边，可以自然提一下增加代入感；但如果用户根本没提到相关内容，别硬塞贸大名词，先好好回应用户的真实困扰。
参考元素：
${anchorHint}
下面是一些校内场景的常见开头，仅供参考（用户问题不贴就别抄）：
${examples}
禁止编造贸大官方资源（心理中心地址、热线以外的校医信息都不说）；危机时只说全国心理援助热线 400-161-9995。`.trim();
}
