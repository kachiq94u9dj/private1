"use client";

// 整理したデータをファイルに書き出すダイアログ。
import { useMemo } from "react";
import { attendeesCsv, buildBackup, downloadText, friendsCsv, type ExportSource } from "@/lib/instagram/export";
import { localDateString } from "@/lib/instagram/selectors";
import { Modal } from "./ui";

export default function ExportModal({ source, onClose }: { source: ExportSource; onClose: () => void }) {
  const today = localDateString();
  const counts = useMemo(() => buildBackup(source).counts, [source]);

  return (
    <Modal title="データを書き出す" onClose={onClose}>
      <p className="tn-muted" style={{ margin: 0 }}>
        友達 {counts.friends.toLocaleString()}人・タグ {counts.tags}個・イベント {counts.events}件
        （招待リスト {counts.attendees.toLocaleString()}人分）を、名前・メモ・タグ・招待状況ごと書き出します。
        ファイルはこの端末に保存され、どこにも送信されません。
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <strong>まるごと（別のアプリや AI に渡す用）</strong>
        <p className="tn-muted" style={{ margin: 0 }}>
          JSON 形式。すべての項目が入っていて、そのまま別の環境に取り込めます。
        </p>
        <button
          type="button"
          className="tn-btn tn-btn-dark"
          style={{ alignSelf: "flex-start" }}
          onClick={() =>
            downloadText(
              `tomodachi-note-backup-${today}.json`,
              JSON.stringify(buildBackup(source), null, 2),
              "application/json",
            )
          }
        >
          まるごと書き出す（JSON）
        </button>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <strong>表で見る用（Excel・Googleスプレッドシート）</strong>
        <p className="tn-muted" style={{ margin: 0 }}>CSV 形式。友達の一覧と、イベントの招待リストの2つです。</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button
            type="button"
            className="tn-btn"
            onClick={() => downloadText(`tomodachi-note-friends-${today}.csv`, friendsCsv(source, today), "text/csv")}
          >
            友達一覧（CSV）
          </button>
          <button
            type="button"
            className="tn-btn"
            onClick={() => downloadText(`tomodachi-note-invites-${today}.csv`, attendeesCsv(source), "text/csv")}
          >
            招待リスト（CSV）
          </button>
        </div>
      </div>
    </Modal>
  );
}
