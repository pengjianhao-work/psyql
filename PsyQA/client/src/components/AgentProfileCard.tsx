import React, { useCallback, useEffect, useState } from 'react';
import {
  AgentProfilePayload,
  getAgentProfile,
  getErrorMessage,
  patchAgentProfile,
  downloadAgentProfileExport,
  UserStaticProfile,
  InterventionProfile
} from '../api';
import type { AgentPersona } from '../types';
import { PERSONA_AVATAR_OPTIONS, PersonaAvatar } from './PersonaAvatar';
import { RagWeightBar } from './RagWeightBar';

const PHASE_LABEL: Record<AgentProfilePayload['phase'], string> = {
  collect: '特征采集期（0–6 月）',
  shape: '人格成型期（7–18 月）',
  mature: '专属 Agent 定型（19–24 月）'
};

const TONE_OPTIONS = [
  { value: '', label: '未设置' },
  { value: 'gentle', label: '温和共情' },
  { value: 'rational', label: '理性分析' },
  { value: 'brief', label: '简短开导' }
];

function splitList(raw: string): string[] {
  return raw
    .split(/[,，、;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function joinList(items?: string[]): string {
  return items?.join('、') ?? '';
}

interface AgentProfileCardProps {
  userId: string;
  /** 保存成功后回调，供外层同步聊天页形象 */
  onProfileUpdate?: (profile: AgentProfilePayload) => void;
}

/**
 * M7 专属 Agent 档案：只保留人设（名字/头像/性格/语气/口头禅/说话习惯）、
 * 沟通/支持偏好与导出配置。L1/L2/L3 记忆统一由「记忆与知识中心」承载。
 */
export const AgentProfileCard: React.FC<AgentProfileCardProps> = ({ userId, onProfileUpdate }) => {
  const [profile, setProfile] = useState<AgentProfilePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const [basicAge, setBasicAge] = useState('');
  const [basicOccupation, setBasicOccupation] = useState('');
  const [basicFamily, setBasicFamily] = useState('');
  const [basicEvents, setBasicEvents] = useState('');
  const [preferredTone, setPreferredTone] = useState('');
  const [sensitiveTopics, setSensitiveTopics] = useState('');
  const [avoidPhrases, setAvoidPhrases] = useState('');
  const [effectiveApproaches, setEffectiveApproaches] = useState('');
  const [agentPrompt, setAgentPrompt] = useState('');

  const [personaName, setPersonaName] = useState('');
  const [personaAvatarKey, setPersonaAvatarKey] = useState('');
  const [personaPersonality, setPersonaPersonality] = useState('');
  const [personaTone, setPersonaTone] = useState('');
  const [personaCatchphrase, setPersonaCatchphrase] = useState('');
  const [personaStyle, setPersonaStyle] = useState('');

  const fillForm = useCallback((data: AgentProfilePayload) => {
    const b = data.basicJson;
    setBasicAge(b?.age !== undefined ? String(b.age) : '');
    setBasicOccupation(b?.occupation ?? '');
    setBasicFamily(b?.familyBackground ?? '');
    setBasicEvents(joinList(b?.majorLifeEvents));
    setPreferredTone(data.interventionJson?.preferredTone ?? '');
    setSensitiveTopics(joinList(data.interventionJson?.sensitiveTopics));
    setAvoidPhrases(joinList(data.interventionJson?.avoidPhrases));
    setEffectiveApproaches(joinList(data.interventionJson?.effectiveApproaches));
    setAgentPrompt(data.agentSystemPrompt ?? '');
    const p = data.basicJson?.persona;
    setPersonaName(p?.name ?? '');
    setPersonaAvatarKey(p?.avatarKey ?? '');
    setPersonaPersonality(p?.personality ?? '');
    setPersonaTone(p?.toneStyle ?? '');
    setPersonaCatchphrase(p?.catchphrase ?? '');
    setPersonaStyle(p?.speakingStyle ?? '');
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getAgentProfile(userId);
      setProfile(data);
      fillForm(data);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [userId, fillForm]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const basic: UserStaticProfile = {
        occupation: basicOccupation.trim() || undefined,
        familyBackground: basicFamily.trim() || undefined,
        majorLifeEvents: splitList(basicEvents)
      };
      const ageNum = basicAge.trim() ? Number(basicAge) : undefined;
      if (ageNum !== undefined && !Number.isNaN(ageNum)) {
        basic.age = ageNum;
      } else if (basicAge.trim()) {
        basic.age = basicAge.trim();
      }

      const intervention: Partial<InterventionProfile> = {
        preferredTone: preferredTone || undefined,
        sensitiveTopics: splitList(sensitiveTopics),
        avoidPhrases: splitList(avoidPhrases),
        effectiveApproaches: splitList(effectiveApproaches)
      };

      const result = await patchAgentProfile({
        userId,
        basic,
        intervention,
        ...(profile?.phase === 'mature' && agentPrompt.trim()
          ? { agentSystemPrompt: agentPrompt.trim() }
          : {})
      });
      const nextProfile = { ...result.profile, phase: result.phase, ragWeights: result.ragWeights };
      setProfile(nextProfile);
      fillForm(nextProfile);
      onProfileUpdate?.(nextProfile);
      setEditing(false);
      setMessage('专属档案已保存');
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const buildPersonaDraft = (): AgentPersona => ({
    name: personaName.trim() || undefined,
    avatarKey: personaAvatarKey || undefined,
    personality: personaPersonality.trim() || undefined,
    toneStyle: personaTone.trim() || undefined,
    catchphrase: personaCatchphrase.trim() || undefined,
    speakingStyle: personaStyle.trim() || undefined
  });

  /** 与服务端 formatPersonaForPrompt 同步的预览文案 */
  const personaPreview = (): string => {
    const draft = buildPersonaDraft();
    const fields: string[] = [];
    if (draft.name) fields.push(`- 名字：${draft.name}`);
    if (draft.personality) fields.push(`- 性格：${draft.personality}`);
    if (draft.toneStyle) fields.push(`- 语气：${draft.toneStyle}`);
    if (draft.catchphrase) {
      fields.push(`- 口头禅：${draft.catchphrase}（偶尔自然使用，不要每句都带）`);
    }
    if (draft.speakingStyle) fields.push(`- 说话习惯：${draft.speakingStyle}`);
    if (!fields.length) return '';
    return `【TA 给你的形象设定】\n${fields.join('　')}\n无论设定如何，你始终是温暖、稳重的陪伴者；危机时以安全为先。`;
  };

  const handlePersonaSave = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const result = await patchAgentProfile({
        userId,
        basic: { persona: buildPersonaDraft() }
      });
      const nextProfile = { ...result.profile, phase: result.phase, ragWeights: result.ragWeights };
      setProfile(nextProfile);
      fillForm(nextProfile);
      onProfileUpdate?.(nextProfile);
      setMessage('形象设定已保存');
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    setError(null);
    try {
      await downloadAgentProfileExport(userId);
      setMessage('配置包已下载');
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setExporting(false);
    }
  };

  if (loading) {
    return (
      <div className="agent-profile-card">
        <h4>专属 Agent 档案</h4>
        <p className="agent-profile-muted">加载中…</p>
      </div>
    );
  }

  if (error && !profile) {
    return (
      <div className="agent-profile-card">
        <h4>专属 Agent 档案</h4>
        <p className="agent-profile-error">{error}</p>
        <button type="button" className="agent-profile-btn" onClick={() => void load()}>
          重试
        </button>
      </div>
    );
  }

  if (!profile) return null;

  return (
    <div className="agent-profile-card">
      <div className="agent-profile-head">
        <h4>专属 Agent 档案</h4>
        <span className={`agent-phase-badge phase-${profile.phase}`}>
          {PHASE_LABEL[profile.phase]}
        </span>
      </div>

      <RagWeightBar weights={profile.ragWeights} />

      <button
        type="button"
        className="agent-profile-btn memory-center-guide"
        onClick={() => window.dispatchEvent(new CustomEvent('psyqa:open-memory-center'))}
      >
        前往记忆与知识中心 →
      </button>
      <p className="agent-profile-muted memory-layer-desc">
        对话记忆、记忆事实与阶段画像已统一收进「记忆与知识中心」，可查看、纠正或暂停写入。
      </p>

      <div className="memory-tab-panel">
        <p className="agent-profile-muted memory-layer-desc">
          形象设定：给陪伴你的 Agent 一个名字和样子。它只影响聊天里的称呼与语气，安全规则不变。
        </p>
        <div className="agent-profile-form">
          <div className="persona-swatch-row">
            <span className="persona-swatch-label">头像</span>
            <div className="persona-swatch-grid" role="radiogroup" aria-label="选择头像">
              {PERSONA_AVATAR_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  role="radio"
                  aria-checked={personaAvatarKey === opt.key}
                  className={`persona-swatch${personaAvatarKey === opt.key ? ' active' : ''}`}
                  onClick={() =>
                    setPersonaAvatarKey(personaAvatarKey === opt.key ? '' : opt.key)
                  }
                  title={opt.label}
                >
                  <PersonaAvatar avatarKey={opt.key} size={34} />
                </button>
              ))}
            </div>
          </div>
          <label>
            名字（不超过 12 字）
            <input type="text" value={personaName} maxLength={12} onChange={(e) => setPersonaName(e.target.value)} placeholder="比如：小港、阿暖" />
          </label>
          <label>
            性格（不超过 30 字）
            <input type="text" value={personaPersonality} maxLength={30} onChange={(e) => setPersonaPersonality(e.target.value)} placeholder="比如：温和慢热、有点幽默" />
          </label>
          <label>
            语气（不超过 20 字）
            <input type="text" value={personaTone} maxLength={20} onChange={(e) => setPersonaTone(e.target.value)} placeholder="比如：轻声细语、像朋友聊天" />
          </label>
          <label>
            口头禅（不超过 20 字）
            <input type="text" value={personaCatchphrase} maxLength={20} onChange={(e) => setPersonaCatchphrase(e.target.value)} placeholder="比如：慢慢来，我在听" />
          </label>
          <label>
            说话习惯（不超过 40 字）
            <input type="text" value={personaStyle} maxLength={40} onChange={(e) => setPersonaStyle(e.target.value)} placeholder="比如：多用短句，少讲道理" />
          </label>
        </div>
        {personaPreview() ? (
          <div className="persona-preview">
            <strong>它会这样被介绍给模型</strong>
            <pre>{personaPreview()}</pre>
          </div>
        ) : (
          <p className="agent-profile-muted">
            还没有填内容。设定后，聊天页会显示这里的头像和名字。
          </p>
        )}
        <div className="agent-profile-actions">
          <button type="button" className="agent-profile-btn primary" onClick={() => void handlePersonaSave()} disabled={saving}>
            {saving ? '保存中…' : '保存形象'}
          </button>
          <button type="button" className="agent-profile-btn" onClick={() => fillForm(profile)} disabled={saving}>
            还原
          </button>
        </div>
      </div>

      <div className="memory-tab-panel">
        <p className="agent-profile-muted memory-layer-desc">
          沟通与支持偏好：告诉它怎样回应你更舒服。
        </p>
        {!editing ? (
          <>
            {profile.basicJson && (
              <dl className="agent-profile-dl">
                {profile.basicJson.age !== undefined && (<><dt>年龄</dt><dd>{profile.basicJson.age}</dd></>)}
                {profile.basicJson.occupation && (<><dt>职业</dt><dd>{profile.basicJson.occupation}</dd></>)}
                {profile.basicJson.familyBackground && (<><dt>原生家庭</dt><dd>{profile.basicJson.familyBackground}</dd></>)}
                {(profile.basicJson.majorLifeEvents?.length ?? 0) > 0 && (<><dt>重大经历</dt><dd>{profile.basicJson.majorLifeEvents!.join('、')}</dd></>)}
              </dl>
            )}
            {profile.interventionJson && (
              <div className="agent-profile-section">
                {profile.interventionJson.preferredTone && (
                  <p><strong>沟通偏好：</strong>{TONE_OPTIONS.find((o) => o.value === profile.interventionJson!.preferredTone)?.label ?? profile.interventionJson.preferredTone}</p>
                )}
                {(profile.interventionJson.sensitiveTopics?.length ?? 0) > 0 && (
                  <p><strong>敏感话题：</strong>{profile.interventionJson!.sensitiveTopics.join('、')}</p>
                )}
                {(profile.interventionJson.avoidPhrases?.length ?? 0) > 0 && (
                  <p><strong>避雷话术：</strong>{profile.interventionJson!.avoidPhrases.join('、')}</p>
                )}
                {(profile.interventionJson.effectiveApproaches?.length ?? 0) > 0 && (
                  <p><strong>有效疏导：</strong>{profile.interventionJson!.effectiveApproaches.join('、')}</p>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="agent-profile-form">
            <label>年龄<input type="text" value={basicAge} onChange={(e) => setBasicAge(e.target.value)} /></label>
            <label>职业<input type="text" value={basicOccupation} onChange={(e) => setBasicOccupation(e.target.value)} /></label>
            <label>原生家庭<textarea rows={2} value={basicFamily} onChange={(e) => setBasicFamily(e.target.value)} /></label>
            <label>重大经历（顿号或逗号分隔）<input type="text" value={basicEvents} onChange={(e) => setBasicEvents(e.target.value)} /></label>
            <label>
              沟通偏好
              <select value={preferredTone} onChange={(e) => setPreferredTone(e.target.value)}>
                {TONE_OPTIONS.map((o) => (<option key={o.value || 'none'} value={o.value}>{o.label}</option>))}
              </select>
            </label>
            <label>敏感话题（顿号分隔）<input type="text" value={sensitiveTopics} onChange={(e) => setSensitiveTopics(e.target.value)} /></label>
            <label>避雷话术（顿号分隔）<input type="text" value={avoidPhrases} onChange={(e) => setAvoidPhrases(e.target.value)} /></label>
            <label>有效疏导方式（顿号分隔）<input type="text" value={effectiveApproaches} onChange={(e) => setEffectiveApproaches(e.target.value)} /></label>
            {profile.phase === 'mature' && (
              <label>
                专属 Agent 人设
                <textarea rows={4} value={agentPrompt} onChange={(e) => setAgentPrompt(e.target.value)} placeholder="19–24 月阶段可编辑；也可由年度报告自动生成" />
              </label>
            )}
          </div>
        )}
      </div>

      <div className="agent-profile-actions">
        {!editing ? (
          <>
            <button type="button" className="agent-profile-btn primary" onClick={() => setEditing(true)}>
              编辑档案
            </button>
            <button type="button" className="agent-profile-btn" onClick={() => void handleExport()} disabled={exporting}>
              {exporting ? '导出中…' : '导出配置包'}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="agent-profile-btn primary" onClick={() => void handleSave()} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </button>
            <button type="button" className="agent-profile-btn" onClick={() => { fillForm(profile); setEditing(false); setError(null); }} disabled={saving}>
              取消
            </button>
          </>
        )}
      </div>

      {message && <p className="agent-profile-message" role="status">{message}</p>}
      {error && <p className="agent-profile-error" role="alert">{error}</p>}
    </div>
  );
};
