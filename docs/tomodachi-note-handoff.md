# ともだちノート 引き継ぎ仕様書（別のAIで同じ形に再現するための1ファイル版）

> 作成: 2026-12-19 / 元のコード: GitHub `kachiq94u9dj/private1` の `/instagram`
> このファイル1つを別のAI（Claude・Gemini・ChatGPT・Cursor など）に渡せば、同じアプリを作り直せるように書いています。
> 一番下に「そのまま貼れる依頼文」があります。

---

## 0. このアプリは何か

Instagram の友達（フォロワー・フォロー中）を一覧で整理し、飲み会などのイベントごとに
「誘った・返事・出席・支払い」を管理する、**自分ひとり用**の Web アプリ。

- 利用者: 持ち主1人だけ（メールのログインリンクでログイン。他人は見られない）
- 想定規模: 友達 2,000〜3,000人、イベント 数件〜数十件
- 画面: ログイン / 友達一覧 / イベント（招待リスト）/ イベント作成・編集
- PC とスマホの両方で使う（幅 760px 以下はスマホ用レイアウト）
- 文言はすべて日本語。会費の通貨は RM（マレーシア・リンギット）

### やらないこと（作らない）
- DM の自動送信、Instagram からの自動取得（規約違反になるため）
- DM 本文の保存・検索、CSV 書き出し、複数アカウント、他人との共有

---

## 1. 技術構成

| 役割 | 使うもの |
|---|---|
| 画面 | Next.js 15（App Router）＋ React 19 ＋ TypeScript。ページは `/instagram` の1つ、中身はクライアントコンポーネント |
| データ保存・ログイン | Supabase（Postgres ＋ Auth のマジックリンク）。`@supabase/supabase-js` v2 |
| ZIP 読み込み | `@zip.js/zip.js`（ブラウザ内で必要な HTML だけ展開） |
| 見た目 | 素の CSS 1ファイル（クラス名は `tn-` で始める）。フォントは Google Fonts の Zen Kaku Gothic New |
| 公開 | Cloudflare Workers（OpenNext: `@opennextjs/cloudflare`、`wrangler`）。Vercel でも可 |

サーバー側の処理（API ルート）は無い。ブラウザから Supabase に直接読み書きし、安全性は RLS（行単位の権限）で守る。

---

## 2. データベース（Supabase / Postgres）

**すべてのテーブルに `owner_id` を持たせ、RLS で `owner_id = auth.uid()` の行しか読み書きできないようにする。**
匿名（ログインしていない）キーでは何も読めない。下の SQL を Supabase の SQL Editor でそのまま実行すれば、今と同じ形になる。

```sql
-- 友達
create table public.ig_friends (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  username text not null,                       -- Instagram のユーザー名（小文字）
  display_name text not null default '',        -- 名前（DM の相手名から自動 or 手入力）
  met_where text not null default '',           -- 出会い
  last_met_on date,                             -- 最後に会った日（手入力）
  is_follower boolean not null default false,
  is_following boolean not null default false,
  followed_me_at timestamptz,                   -- フォローされた日時
  i_followed_at timestamptz,                    -- フォローした日時
  dm_count integer not null default 0,          -- 1対1 DM の件数
  last_dm_at timestamptz,                       -- 最後の DM 日時
  note text not null default '',                -- メモ
  imported_at timestamptz not null default now(),
  unique (owner_id, username)
);

-- タグ（コミュニティ＝出会った場所など / 属性）
create table public.ig_tags (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('community', 'attribute')),
  color text not null default '',               -- red/green/blue/purple/yellow/teal/pink/gray
  created_at timestamptz not null default now(),
  unique (owner_id, kind, name)
);

create table public.ig_friend_tags (
  friend_id uuid not null references public.ig_friends (id) on delete cascade,
  tag_id uuid not null references public.ig_tags (id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  primary key (friend_id, tag_id)
);

-- イベント
create table public.ig_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null,
  event_date date,
  start_time time,
  location text not null default '',
  fee integer check (fee >= 0),                 -- 会費（null=未設定、0=無料）
  currency text not null default 'RM',
  capacity integer check (capacity > 0),        -- 定員
  pay_method text not null default 'cash'
    check (pay_method in ('cash', 'transfer', 'duitnow', 'none')),
  invite_message text not null default '',      -- 空なら自動作成の文面を使う
  note text not null default '',
  created_at timestamptz not null default now()
);

-- 招待リスト（イベント × 友達）
create table public.ig_event_attendees (
  event_id uuid not null references public.ig_events (id) on delete cascade,
  friend_id uuid not null references public.ig_friends (id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  invited boolean not null default false,       -- 誘った
  reply text not null default 'none' check (reply in ('none', 'yes', 'maybe', 'no')), -- 返事
  attended boolean not null default false,      -- 出席
  paid boolean not null default false,          -- 支払い
  note text not null default '',
  updated_at timestamptz not null default now(),
  primary key (event_id, friend_id)
);

create index on public.ig_friends (owner_id);
create index on public.ig_tags (owner_id);
create index on public.ig_friend_tags (owner_id);
create index on public.ig_friend_tags (tag_id);
create index on public.ig_events (owner_id);
create index on public.ig_event_attendees (owner_id);
create index on public.ig_event_attendees (friend_id);

alter table public.ig_friends enable row level security;
alter table public.ig_tags enable row level security;
alter table public.ig_friend_tags enable row level security;
alter table public.ig_events enable row level security;
alter table public.ig_event_attendees enable row level security;

create policy "owner only" on public.ig_friends for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "owner only" on public.ig_tags for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "owner only" on public.ig_friend_tags for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "owner only" on public.ig_events for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "owner only" on public.ig_event_attendees for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

revoke all on public.ig_friends, public.ig_tags, public.ig_friend_tags,
  public.ig_events, public.ig_event_attendees from anon;
```

### データの読み書きのきまり
- 読み込みは5テーブルを並列で全件取得。Supabase は1回1000行までなので、1000行ずつページングする
  （`ig_friends` は username 順、`ig_tags`・`ig_events` は created_at 順）。
- 大量の書き込み（取り込み・招待リスト追加）は 500 行ずつに分けて送る。
- 招待リストへの追加は `upsert(onConflict: event_id,friend_id, ignoreDuplicates: true)`。すでに入っている人はそのまま。
- 友達の編集を保存するときは、プロフィール項目を update → その人のタグを全部消して入れ直す。
- 招待リストの1項目を変えたら `updated_at` を今の時刻にする。

---

## 3. ログイン

- Supabase Auth のマジックリンク（`signInWithOtp({ email, options: { emailRedirectTo: 今のページのURL } })`）。
- クライアントは `persistSession: true, detectSessionInUrl: true` で作る（メールのリンクから戻ったら自動でログイン）。
- 未ログインのときはログイン画面だけを出し、データは一切読まない。
- 送信後は「〇〇にログイン用のリンクを送りました」と表示。
- エラーは英語のまま出さず日本語で案内する:
  - 送りすぎ（HTTP 429 / `rate limit`）→「ログインリンクを短時間に送りすぎました。すでに届いているメール（件名『Your sign-in link』）のうち一番新しいものを開いてください。届いていなければ、1時間ほど待ってからもう一度送ってください。」
  - つながらない（`Failed to fetch`）→「サーバーにつながりませんでした。データベースが一時停止している可能性があります。少し待ってからもう一度お試しください。」
- Supabase 側の設定:
  - Authentication → URL Configuration → Redirect URLs に公開 URL（例 `https://○○/instagram`）と `http://localhost:3000/instagram` を入れる。
  - 本人が一度ログインした後、「Allow new users to sign up」をオフにして他人が登録できないようにする。

---

## 4. Instagram データの取り込み

入力は Instagram 公式「個人情報をダウンロード」の **HTML 形式** の ZIP（または展開したフォルダ）。
ヘッダーの「Instagramから取り込み」ボタンからダイアログを開き、ファイル選択かドラッグ＆ドロップで入れる。

### 原則
- **解析はすべてブラウザの中で行う。** Supabase に送るのはユーザー名・日時・DM の件数と最終日時・DM の相手名だけ。DM 本文や写真は送らない。
- エクスポートは数 GB になるので、ZIP 全体を読み込まず、目次を見て必要な HTML だけを展開する（`@zip.js/zip.js` の `ZipReader`、Web Worker は使わない設定）。
- DOM を使わず文字列処理（正規表現）で解析する（Node でもテストできるように）。

### 読むファイル（パスで判定）
| 種類 | パスの条件（正規表現） |
|---|---|
| フォロワー | `followers_and_following/followers(_数字)?.html` |
| フォロー中 | `followers_and_following/following.html` |
| DM | `messages/inbox/<フォルダ名>/message_数字.html` |

※ 同じファイル名が Threads のフォルダにもあるので、必ず `followers_and_following/` の下かで区別する。

### フォロワー／フォロー中の読み方
- HTML 中の `href="https://(www.)instagram.com/(_u/)?<ユーザー名>/"` をすべて拾う（ユーザー名は `[A-Za-z0-9._]{1,30}`、小文字にする）。
- `accounts, explore, p, reel, reels, stories, direct, about, legal` はユーザー名ではないので除く。同じ人は1回だけ。
- そのリンクから次のリンクまでの間のテキストに出てくる最初の日時を、その人の日時にする。
- 日時は次の3形式に対応（午前/午後・am/pm を24時間に直し、ISO 文字列に）:
  - 英語: `Nov 3, 2025 9:41 pm`（月は3文字略称、秒あり/なし、カンマあり/なし）
  - 日本語: `2025年11月3日 午後9:41`（午前/午後は前でも後でもよい）
  - 月が先: `11月 3, 2025 21:41`

### DM の読み方
- フォルダごとにまとめる。テキスト中の日時の数＝メッセージ件数、一番新しい日時＝最終 DM。
- `Participants: ` または `参加者：` の人数が3人以上ならグループ DM として除外。
- `<title>` を相手の表示名とする（`Instagram` `Messages` `メッセージ` などは除く）。
- フォルダ名（例 `taro.yamada_123456789`）の末尾 `_数字` を取り、英数字だけを小文字で比べて、既知のユーザー名と対応させる。
  同じ形になるユーザー名が2人いたら対応させない。対応できなかったものは件数を画面に出す。

### 保存のしかた（再取り込みしても手入力は消さない）
- `(owner_id, username)` で upsert。更新するのはフォロー状態・日時・DM 件数・最終 DM・`imported_at`。
- `display_name` は **今が空の人だけ** DM の相手名を入れる（手で直した名前は上書きしない）。
- 名前・出会い・最後に会った日・メモ・タグ・イベントの記録は残す。
- 今回のデータに出てこない人は削除せず、`is_follower=false, is_following=false`（つながりなし）にする。その人数を画面に出す。

---

## 5. 画面と動き

### 5-1. 共通
- ヘッダー: 黒い角丸アイコン（人2人）＋「ともだちノート」＋「Instagramの友達とイベントをまとめて管理」、
  ログイン中のメールアドレス、ログアウト、「Instagramから取り込み」、「データを書き出す」（8-2）。
- PC は上部タブ、スマホは画面下のタブで「友達 / イベント」を切り替える。
- 読み込み中・保存失敗は画面上に日本語で表示（「データを読み込めませんでした: …」など）。

### 5-2. 友達一覧
- 左側（スマホは横スクロールのチップ）にタグの一覧と人数。
  - コミュニティ（色付き）を1つ選んで絞り込み。属性も1つだけ選べる。両方選ぶと両方に当てはまる人。
  - 「編集」で削除できる（削除すると友達からも外れる）。スマホは「タグを管理」から作成・削除。
- 検索欄: ユーザー名（先頭の `@` は無視）・名前・メモ・出会い・タグ名で部分一致。
- **並び順は「つながった日（フォローした/された日の新しい方）の新しい順、同じならユーザー名順」で固定。**
  編集で変わる項目では並べない（保存してもカードの位置が動かないように）。
- 「さらに表示」は無し。最初から全員を表示し、画面外のカードは `content-visibility: auto` で描画を後回しにして軽くする。
- カード（1人分）:
  - チェックボックス（選択）
  - アバター: 名前が日本語なら名の1文字目（佐藤 美咲 → 美）、英字なら最初と最後の語の頭文字（Wei Jie Lim → WL）、名前が無ければユーザー名の英数字2文字
  - 名前を太字で、その下に `@ユーザー名`（どちらも Instagram のプロフィール `https://www.instagram.com/<ユーザー名>/` へのリンク）。名前が空ならユーザー名を太字にし、下に「名前未入力」
  - タグのチップ
  - メモ（3行まで）
  - 「追加済み」の帯: その人が入っている**これからの**イベントをすべて並べる（招待先の選択とは関係なく）
- カードを押すと編集画面（モーダル）: 名前 → メモ → 出会い → 最後に会った日 → タグ（コミュニティ・属性）の順。
  参考情報として関係（相互フォロー/フォロワー/フォロー中/つながりなし）、フォローされた日、DM 件数、最終 DM、
  参加歴「招待 N回 · 参加 N回」（無ければ「まだ誘っていません」）を表示。
- 選択中バー（PC・スマホとも画面下に浮かべる。出入りしてもカードの位置が動かない）:
  - 「N人を選択中」、選択解除
  - 招待先イベントのチップ（これからのイベントだけ）。押すたびに選択/解除で**複数選べる**。
    最初は一番日付が先の募集中イベントが選ばれた状態。選んだものは `localStorage`（キー `tomodachi-note:target-event-ids`）に覚える。
  - 「招待リストに追加」（複数なら「Nつのイベントに追加」）: 画面は移らず、選択を解除して同じ位置に残る。
    画面下に「〇人を『イベント名』の招待リストに追加しました」を数秒出し、「イベントを見る」で招待リストへ移れる。
  - `@ユーザー名をコピー`（改行区切り）、プロフィールのリンク一覧

### 5-3. イベント（招待リスト）
- イベントの一覧: 日付の新しい順（これからのものが上）。日付が今日より前なら「終了」、それ以外は「募集中」。日付未定は一番新しい扱い。
- 選んだイベントの見出し: 日時「2026年11月21日(土) 18:00」、場所、会費（`会費 RM80` / `無料` / `会費未設定`）、定員。編集・削除ボタン。
- 集計（4つ）:
  - 誘った: 誘った人数 / リスト人数
  - 参加予定: 返事が「参加」の人数 / 定員（未定・未返信は誘った人の中で数える）
  - 出席: 出席人数。終了したイベントは「参加予定 N人中 N人が来場」
  - 支払い: 支払い済み / 参加予定、と集金額
  - 割合のバーは 0〜100% に丸める
- 絞り込み: すべて / まだ誘ってない（誘ってない）/ 未返信（誘った＆返事なし）/ 未払い（返事が参加＆未払い）。それぞれ人数つき。
- 招待リストの1行（スマホは4つのセルを並べたカード）:
  - 誘った（はい/未）: 押すと切り替え
  - 返事: 押すたびに 未返信 → 参加 → 未定 → 不参加 → 未返信。**返事を押すと「誘った」も自動でオン**
  - 出席: 押すと切り替え
  - 支払い: 押すと切り替え
  - リストから外す
- 「友達を選んで追加」: 友達一覧に移り、招待先をこのイベントにする。
- 出力: `@ユーザー名` の一括コピー、プロフィールのリンク一覧（表示中の人が対象）。
- 「未払いの人にリマインド」: 未払いの人のリンク一覧と、DM に貼る文面をコピー。
  説明文「Instagram の規約上、DM は自動では送れません。下の文面をコピーして、一人ずつ DM で送ってください。」
  文面: `「{イベント名}」（{2026年11月21日(土) 18:00}）の{会費 RM80}{（当日現金）}のお支払いがまだのようです。当日までにお願いできると助かります!`
  （会費が無ければ「会費」、集金方法が「なし」なら括弧を付けない）

### 5-4. イベント作成・編集（専用画面）
- テンプレート（作成時だけ表示）:

  | ボタン | タイトル | 場所 | 会費 | 定員 | 開始 | 集金方法 |
  |---|---|---|---|---|---|---|
  | 飲み会 | 飲み会 | Bukit Bintang | 80 | 12 | 20:00 | 当日現金 |
  | BBQ | BBQナイト | Mont Kiara | 60 | 15 | 18:00 | 事前振込 |
  | ボードゲーム会 | ボードゲーム会 | Bangsar South | 25 | 8 | 14:00 | DuitNow QR |
  | 朝ラン | KLCC朝ラン | KLCC公園 | 0 | 20 | 07:00 | なし |

- 入力: イベント名、日付、開始時刻、場所、会費、定員、集金方法（当日現金 / 事前振込 / DuitNow QR / なし）、メモ。
  会費・定員は空なら null、数値は四捨五入して0以上。定員0は null。
- 誘う候補のコミュニティ（作成時だけ）: タグを選ぶと、作成後に友達一覧へ移り、そのコミュニティの友達が選択された状態になる。
- 招待メッセージ（DM 用）: 入力内容から自動で作り、手で直せる。「自動に戻す」「コピー」ボタン。
  自動の文面と同じなら DB には空文字で保存（あとで内容を変えたら自動文面も追従する）。自動文面:
  ```
  {イベント名 or イベント}を開催します!
  日時:{2026年11月21日(土) 18:00 or 調整中}
  場所:{場所 or 調整中}
  会費:{RM80(当日現金) or 無料}
  定員:{12}人        ← 定員があるときだけ
  （空行）
  来られそうだったら返信ください!
  ```
- 右側（スマホは下）にプレビュー。
- 「作成して友達を選ぶ」で作成 → 友達一覧へ移り、招待先をそのイベントにする。編集は同じ画面で「保存」。

### 5-5. 計算のきまり（まとめ）
- 今日の日付はブラウザのローカル日付（`YYYY-MM-DD`）。
- 終了: `event_date < 今日`
- 参加歴: 招待回数＝その人が入っている招待リストの数。参加回数＝出席した数＋（これからのイベントで返事が参加）の数。
- 最後に会った日: 手入力の日付と、出席にチェックしたイベントの日付のうち新しい方。
- 日付表示: `11/21(土)`、`10月12日`（今年でなければ `2025年10月12日`）、未入力は `—`、日付が無いイベントは「日付未定」。

---

## 6. デザイン

- 落ち着いた生成り色の背景に白いカード、角丸、黒いボタン。数字は等幅（`font-variant-numeric: tabular-nums`）。
- フォント: `"Zen Kaku Gothic New", "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif`、本文 14px / 行間 1.5
- 色:

  | 用途 | 色 |
  |---|---|
  | 背景 | `#f5f3ee` |
  | カード | `#ffffff` |
  | 薄い面 | `#f1eee8` |
  | 入力欄 | `#fbfaf7` |
  | 文字（濃・中・薄） | `#1b1a18` / `#4a4640` / `#66625b` |
  | 線・枠 | `#e4e0d8` / `#efece6` / `#d6d1c7` / `#bdb6aa` |
  | アクセント（橙） | `#c2410c`（薄 `#fff7f2`） |
  | 緑（参加・済み） | `#1e6b34` / 薄 `#e3f1e6` / 線 `#b9dcc2` |
  | 黄（未定） | `#7a4f00` / 薄 `#fbefd5` / 線 `#eed8a6` |
  | 青 | `#1d4e9e` / 薄 `#eef3fc` / 線 `#bfd0ee` |
  | 灰 | `#55514b` / 薄 `#efede9` / 線 `#dad6cf` |
  | エラー文字 | `#b3261e`（13px） |

- タグの色（文字 / 背景）: 赤 `#9A3412`/`#FDE4D6`、緑 `#166534`/`#DCF0E2`、青 `#1E4F91`/`#DFEAFB`、紫 `#5B2E91`/`#ECE3F7`、
  黄 `#734D00`/`#FAEDC8`、青緑 `#0F5959`/`#D9EFEF`、桃 `#9D2463`/`#FBE2EE`、灰 `#4A4640`/`#EFEDE9`（不明な色は灰）
- 参考画像: リポジトリの `design/instagram/`（`02-friends-pc/sp.png`、`03-events-pc/sp.png`、`04-create-pc/sp.png`、
  Claude Design の書き出し `claude-design-2026-11-09.html`）。別のAIに渡すときは、この画像も一緒に添付すると見た目がそろう。

---

## 7. 公開（Cloudflare Workers の場合）

- `wrangler.jsonc` の Worker 名 `tomodachi-note`、OpenNext の設定 `open-next.config.ts`。
- GitHub 連携の設定: Production branch `main`、Build command `npx opennextjs-cloudflare build`、Deploy command `npx wrangler deploy`。
  （`npm run build` だけだと deploy で失敗する）
- Supabase の URL と公開用キー（publishable / anon）は `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` で渡す。
  公開用キーは見られても RLS で守られているので問題ない。**service_role キーは絶対に画面側に入れない。**
- 公開 URL を Supabase の Redirect URLs に追加する。

---

## 8. 運用で知っておくこと

- **Supabase 無料プランは、約1週間使わないとプロジェクトが自動で一時停止する。** 止まるとログインで「Failed to fetch」になる。
  Supabase のダッシュボードで「Restore」を押せば数分で戻る（データは消えない）。
- **無料プランのログインメールは1時間に数通まで。** 続けて押すと「email rate limit exceeded」。届いている一番新しいメールを使う。
  回数を増やすには、Supabase に自前のメール送信（SMTP）を設定する。
- 今の本番データ（2026-12-19時点: 友達 2,379件、イベント 5件）を新しい環境に移す場合は、下の「8-2. データの書き出し」で
  書き出した JSON を使う（ID に頼らない形なので、どの環境にも入れられる）。

### 8-2. データの書き出し（エクスポート）

ヘッダーの「データを書き出す」から、手で整理したデータをファイルに保存できる（ブラウザ内で作るだけで、どこにも送信しない）。

| ボタン | ファイル | 用途 |
|---|---|---|
| まるごと書き出す（JSON） | `tomodachi-note-backup-YYYY-MM-DD.json` | 別のアプリ・AI に渡す。全項目入り |
| 友達一覧（CSV） | `tomodachi-note-friends-YYYY-MM-DD.csv` | Excel・スプレッドシートで見る（BOM 付き UTF-8） |
| 招待リスト（CSV） | `tomodachi-note-invites-YYYY-MM-DD.csv` | イベントごとの誘った・返事・出席・支払い |

JSON の形（`format: "tomodachi-note-backup"`, `version: 1`）:

```jsonc
{
  "format": "tomodachi-note-backup",
  "version": 1,
  "exported_at": "2026-12-19T06:30:00.000Z",
  "about": "（項目の意味の説明文）",
  "counts": { "friends": 2379, "tags": 20, "events": 5, "attendees": 24 },
  "tags": [ { "name": "フィリピン🇵🇭", "kind": "community", "color": "teal" } ],
  "friends": [
    {
      "username": "example.user",          // 一意のキー
      "display_name": "なな",
      "note": "フィリピン大学の大学生",
      "met_where": "", "last_met_on": null,
      "communities": ["フィリピン🇵🇭"],       // tags[].name を指す
      "attributes": [],
      "is_follower": true, "is_following": true,
      "followed_me_at": "2025-…Z", "i_followed_at": "2025-…Z",
      "dm_count": 12, "last_dm_at": "2025-…Z"
    }
  ],
  "events": [
    {
      "title": "飲み会", "event_date": "2026-11-21", "start_time": "20:00:00",
      "location": "Bukit Bintang", "fee": 80, "currency": "RM", "capacity": 12,
      "pay_method": "cash", "invite_message": "", "note": "",
      "attendees": [
        { "username": "example.user", "invited": true, "reply": "yes", "attended": false, "paid": false, "note": "" }
      ]
    }
  ]
}
```

新しい環境に入れる手順（作り直す側で実装する「取り込み」）:
1. `tags` を `(kind, name)` で作る（既にあれば使う）
2. `friends` を `username` で upsert し、`communities`・`attributes` の名前からタグを付ける
3. `events` を作り、`attendees` を `username` → 友達の ID に置き換えて招待リストに入れる
4. `owner_id` はログイン中のユーザーのものになる（RLS の既定値 `auth.uid()`）

---

## 9. 完成チェックリスト（作り直したらこれで確認）

- [ ] ログインしていないとデータが見えない。別ユーザーでログインすると何も見えない（RLS）
- [ ] HTML 形式のエクスポート ZIP を入れると、フォロワー/フォロー中/DM 件数が入る。DM 本文は通信に含まれない
- [ ] 再取り込みしても名前・メモ・タグ・招待リストが消えない。手で直した名前が上書きされない
- [ ] 友達カードを編集して保存しても、カードの位置が動かない
- [ ] タグ（コミュニティ1つ＋属性1つ）と検索で絞り込める
- [ ] 選んだ友達を複数のイベントにまとめて追加でき、画面が移らない。再読み込みしても招待先と「追加済み」の帯が残る
- [ ] 返事のセルを押すと「誘った」も自動でオンになる
- [ ] 集計（誘った・参加予定/定員・出席・支払い/集金額）と4つの絞り込みが合っている
- [ ] テンプレートからイベントを作ると、招待メッセージが自動ででき、コピーできる
- [ ] 未払いリマインドの文面がコピーできる
- [ ] スマホ幅（390px）で下タブ・横スクロールのタグ・カード型の招待リストになる
- [ ] 2,000人以上いても一覧がもたつかない
- [ ] 「データを書き出す」で JSON・CSV が保存でき、JSON を取り込むと名前・メモ・タグ・招待状況がそろう

---

## 10. 別のAIにそのまま貼る依頼文

```
添付の「ともだちノート 引き継ぎ仕様書」と同じアプリを作ってください。

- 技術: Next.js 15（App Router）+ React 19 + TypeScript、Supabase（Postgres + Auth マジックリンク）、@zip.js/zip.js
- 仕様書の「2. データベース」の SQL をそのまま使い、RLS で本人の行しか読み書きできないようにしてください
- 「4. Instagram データの取り込み」はブラウザ内だけで解析し、DM 本文はどこにも送らないでください
- 一緒に渡す tomodachi-note-backup-○○.json（今までのデータ）を取り込めるようにして、最初にそれを入れてください（形は「8-2」）
- 画面・文言・計算のきまり・色は「5」「6」の通りにしてください（文言は日本語）
- DM の自動送信や Instagram からの自動取得は作らないでください（規約違反）
- できたら「9. 完成チェックリスト」を1つずつ確認して、結果を教えてください
- わからない点は、勝手に決めずに質問してください
```
