import { useEffect, useRef, useState } from "react";
import type { FeedItem } from "../../../src/dashboard/types.js";
import { alertFor, alertSpeech, handleOf, type FeedPrefs } from "../lib/feed-prefs.js";
import { play, speak } from "../lib/sounds.js";
import { feedStream } from "./useFeed.js";

export interface LastAlert {
  id: string;
  /** "Alert: @elonmusk posted (chime)", for the status line and the screen reader. */
  text: string;
  at: number;
}

/**
 * Sounds or speaks each live item the preferences say to, once, and reports the last alert for the panel's
 * status line. Listens to the stream directly, so a burst between renders is never missed.
 */
export function useFeedAlerts(prefs: FeedPrefs, search: string): LastAlert | null {
  const [last, setLast] = useState<LastAlert | null>(null);
  // The listener is registered once; it reads the latest preferences through the ref.
  const current = useRef({ prefs, search });
  useEffect(() => {
    current.current = { prefs, search };
  }, [prefs, search]);

  useEffect(() => {
    const alerted = new Set<string>();
    return feedStream.onLive((item: FeedItem) => {
      if (alerted.has(item.id)) return;
      const { prefs: p, search: s } = current.current;
      const alert = alertFor(item, p, s);
      if (!alert) return;
      alerted.add(item.id);
      const played =
        alert.sound === "speak" ? speak(alertSpeech(item, alert), p.sound.volume) : play(alert.sound, p.sound.volume);
      const why = alert.reason === "keyword" && alert.word ? ` · "${alert.word}"` : "";
      setLast({
        id: item.id,
        text: `Alert: @${handleOf(item)} ${item.type === "post" ? "posted" : item.text}${why} (${alert.sound}${played ? "" : ", not played: click the bell first"})`,
        at: Date.now(),
      });
    });
  }, []);

  return last;
}
