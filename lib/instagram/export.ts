// 手で整理したデータ（名前・メモ・タグ・イベントの招待状況）を、別のアプリや AI に渡せる形で書き出す。
// ID（UUID）は別の環境では意味がないので、友達は @ユーザー名、タグは名前、イベントは中身で表す。
import type { IgAttendeeRow, IgEventRow, IgFriendRow, IgFriendTagRow, IgTagRow, PayMethod, Reply, TagKind } from "@/lib/supabase";
import { PAY_LABELS, REPLY_LABELS, buildFriendViews, profileUrl, relationLabel, sortEvents } from "./selectors";

export const BACKUP_FORMAT = "tomodachi-note-backup";
export const BACKUP_VERSION = 1;

export interface BackupTag {
  name: string;
  kind: TagKind;
  color: string;
}

export interface BackupFriend {
  username: string;
  display_name: string;
  note: string;
  met_where: string;
  last_met_on: string | null;
  communities: string[];
  attributes: string[];
  is_follower: boolean;
  is_following: boolean;
  followed_me_at: string | null;
  i_followed_at: string | null;
  dm_count: number;
  last_dm_at: string | null;
}

export interface BackupAttendee {
  username: string;
  invited: boolean;
  reply: Reply;
  attended: boolean;
  paid: boolean;
  note: string;
}

export interface BackupEvent {
  title: string;
  event_date: string | null;
  start_time: string | null;
  location: string;
  fee: number | null;
  currency: string;
  capacity: number | null;
  pay_method: PayMethod;
  invite_message: string;
  note: string;
  attendees: BackupAttendee[];
}

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exported_at: string;
  /** 読む人（AI を含む）向けの説明。 */
  about: string;
  counts: { friends: number; tags: number; events: number; attendees: number };
  tags: BackupTag[];
  friends: BackupFriend[];
  events: BackupEvent[];
}

export interface ExportSource {
  friends: IgFriendRow[];
  tags: IgTagRow[];
  friendTags: IgFriendTagRow[];
  events: IgEventRow[];
  attendees: IgAttendeeRow[];
}

const ABOUT =
  "ともだちノート（Instagram の友達とイベントの管理アプリ）の書き出しデータ。" +
  "friends は Instagram の友達で、username が一意のキー。communities / attributes は tags の name を指す。" +
  "events[].attendees[].username は friends の username を指す。" +
  "reply は none=未返信 / yes=参加 / maybe=未定 / no=不参加。" +
  "pay_method は cash=当日現金 / transfer=事前振込 / duitnow=DuitNow QR / none=なし。" +
  "日時は ISO 8601（UTC）、日付は YYYY-MM-DD。";

export function buildBackup(src: ExportSource, now = new Date()): Backup {
  const tagById = new Map(src.tags.map((t) => [t.id, t]));
  const usernameById = new Map(src.friends.map((f) => [f.id, f.username]));

  const tagNamesByFriend = new Map<string, { communities: string[]; attributes: string[] }>();
  for (const ft of src.friendTags) {
    const tag = tagById.get(ft.tag_id);
    if (!tag) continue;
    const entry = tagNamesByFriend.get(ft.friend_id) ?? { communities: [], attributes: [] };
    (tag.kind === "community" ? entry.communities : entry.attributes).push(tag.name);
    tagNamesByFriend.set(ft.friend_id, entry);
  }

  const attendeesByEvent = new Map<string, BackupAttendee[]>();
  let attendeeCount = 0;
  for (const a of src.attendees) {
    const username = usernameById.get(a.friend_id);
    if (!username) continue;
    const list = attendeesByEvent.get(a.event_id) ?? [];
    list.push({ username, invited: a.invited, reply: a.reply, attended: a.attended, paid: a.paid, note: a.note });
    attendeesByEvent.set(a.event_id, list);
    attendeeCount++;
  }

  const friends: BackupFriend[] = [...src.friends]
    .sort((a, b) => a.username.localeCompare(b.username))
    .map((f) => {
      const t = tagNamesByFriend.get(f.id) ?? { communities: [], attributes: [] };
      return {
        username: f.username,
        display_name: f.display_name,
        note: f.note,
        met_where: f.met_where,
        last_met_on: f.last_met_on,
        communities: t.communities,
        attributes: t.attributes,
        is_follower: f.is_follower,
        is_following: f.is_following,
        followed_me_at: f.followed_me_at,
        i_followed_at: f.i_followed_at,
        dm_count: f.dm_count,
        last_dm_at: f.last_dm_at,
      };
    });

  const events: BackupEvent[] = sortEvents(src.events).map((e) => ({
    title: e.title,
    event_date: e.event_date,
    start_time: e.start_time,
    location: e.location,
    fee: e.fee,
    currency: e.currency,
    capacity: e.capacity,
    pay_method: e.pay_method,
    invite_message: e.invite_message,
    note: e.note,
    attendees: (attendeesByEvent.get(e.id) ?? []).sort((a, b) => a.username.localeCompare(b.username)),
  }));

  const tags: BackupTag[] = [...src.tags]
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.created_at.localeCompare(b.created_at))
    .map((t) => ({ name: t.name, kind: t.kind, color: t.color }));

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported_at: now.toISOString(),
    about: ABOUT,
    counts: { friends: friends.length, tags: tags.length, events: events.length, attendees: attendeeCount },
    tags,
    friends,
    events,
  };
}

// ---- CSV（表計算ソフトで見る用） ----

function csvCell(value: string | number | boolean | null): string {
  const s = value === null ? "" : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows: (string | number | boolean | null)[][]): string {
  // 先頭の BOM で Excel でも文字化けしない
  return "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** 友達1人1行。タグは「 / 」区切り。 */
export function friendsCsv(src: ExportSource, today: string): string {
  const views = buildFriendViews(src.friends, src.tags, src.friendTags, src.events, src.attendees, today);
  const header = [
    "ユーザー名", "名前", "プロフィールURL", "コミュニティ", "属性", "メモ", "出会い", "最後に会った日",
    "関係", "フォローされた日", "フォローした日", "DM件数", "最終DM", "招待回数", "参加回数",
  ];
  const rows = [...views]
    .sort((a, b) => a.friend.username.localeCompare(b.friend.username))
    .map((v) => {
      const f = v.friend;
      return [
        f.username,
        f.display_name,
        profileUrl(f.username),
        v.communities.map((t) => t.name).join(" / "),
        v.attributes.map((t) => t.name).join(" / "),
        f.note,
        f.met_where,
        v.lastMet,
        relationLabel(f),
        f.followed_me_at?.slice(0, 10) ?? null,
        f.i_followed_at?.slice(0, 10) ?? null,
        f.dm_count,
        f.last_dm_at?.slice(0, 10) ?? null,
        v.invitedCount,
        v.joinedCount,
      ];
    });
  return toCsv([header, ...rows]);
}

/** 招待リスト1人1行（イベントごと）。 */
export function attendeesCsv(src: ExportSource): string {
  const friendById = new Map(src.friends.map((f) => [f.id, f]));
  const header = ["イベント", "日付", "開始", "場所", "会費", "集金方法", "ユーザー名", "名前", "誘った", "返事", "出席", "支払い", "メモ"];
  const rows: (string | number | boolean | null)[][] = [];
  for (const e of sortEvents(src.events)) {
    const list = src.attendees
      .filter((a) => a.event_id === e.id && friendById.has(a.friend_id))
      .map((a) => ({ a, f: friendById.get(a.friend_id)! }))
      .sort((x, y) => x.f.username.localeCompare(y.f.username));
    for (const { a, f } of list) {
      rows.push([
        e.title,
        e.event_date,
        e.start_time?.slice(0, 5) ?? null,
        e.location,
        e.fee,
        PAY_LABELS[e.pay_method],
        f.username,
        f.display_name,
        a.invited ? "はい" : "未",
        REPLY_LABELS[a.reply],
        a.attended ? "出席" : "",
        a.paid ? "済" : "",
        a.note,
      ]);
    }
  }
  return toCsv([header, ...rows]);
}

// ---- ダウンロード ----

export function downloadText(filename: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
