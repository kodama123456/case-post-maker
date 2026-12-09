/** ChatGPT プロジェクト「症例タイトル＆キャプション」に貼る依頼文 */
export interface PromptInput {
  procedures: string;
  progress: string;
  sex: '男性' | '女性';
  scope: '全顔モニター' | '部分モニター';
  revision: boolean;
  concern: string;
  comment: string;
  english: boolean;
}

export const PROGRESS_OPTIONS = [
  { value: 'JustAfter', label: '術直後', text: '術直後' },
  { value: '1week', label: '1週間', text: '術後1週間' },
  { value: '2w', label: '2週間', text: '術後2週間' },
  { value: '1M', label: '1ヶ月', text: '術後1ヶ月' },
  { value: '3M', label: '3ヶ月', text: '術後3ヶ月' },
  { value: '6M', label: '6ヶ月', text: '術後6ヶ月' },
] as const;
export type Progress = (typeof PROGRESS_OPTIONS)[number]['value'];

/** 写真に入れる表記（例: AFTER 6M / JUST AFTER） */
export function afterLabel(p: Progress) {
  return p === 'JustAfter' ? 'JUST AFTER' : `AFTER ${p}`;
}

export function progressText(p: Progress) {
  return PROGRESS_OPTIONS.find((o) => o.value === p)!.text;
}

/**
 * フォルダ名から術式部分を取り出す（例: 【全顔】銀_18561_氏名_鼻フル(肋)_貴族猫 → 鼻フル(肋)_貴族猫）。
 * 院・ID・氏名は依頼文に入れない。
 */
export function proceduresFromFolder(folder: string) {
  const s = folder.replace(/^【[^】]*】/, '');
  const parts = s.split('_');
  return parts.length > 3 ? parts.slice(3).join('_') : '';
}

export function isFullFace(folder: string) {
  return folder.startsWith('【全顔】');
}

/** official: 術式マスタで当たった正式名（「、」区切り）。あれば略称の後ろに括弧で添える */
export function buildPrompt(p: PromptInput, official = '') {
  return [
    `【術式】${p.procedures}${official ? `（正式名：${official}）` : ''}`,
    `【経過】術前／${p.progress}`,
    `【属性】${p.sex}・${p.scope}・他院修正${p.revision ? 'あり' : 'なし'}`,
    `【悩み】${p.concern}`,
    `【一言コメント】${p.comment}`,
    `【依頼】表紙の案とキャプション（英訳${p.english ? 'あり' : 'なし'}）`,
  ].join('\n');
}
