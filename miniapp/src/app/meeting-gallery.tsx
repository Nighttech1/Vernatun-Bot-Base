import { useRef, useState } from "react";
import Image from "next/image";
import { ChevronLeft, ChevronRight, X } from "lucide-react";

const base = process.env.NEXT_PUBLIC_BASE_PATH || "";

export function MeetingGallery({ ids, title }: { ids: string[]; title: string }) {
  const [selectedId, setSelectedId] = useState(ids[0]);
  const selected = Math.max(0, ids.indexOf(selectedId));
  const viewer = useRef<HTMLDialogElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  function move(step: number) {
    const target = selected + step;
    if (target < 0 || target >= ids.length) return;
    setSelectedId(ids[target]);
    strip.current?.scrollTo({ left: (strip.current.children[target] as HTMLElement).offsetLeft });
  }

  const url = (id: string) => base + "/api/meeting-photos/" + id;
  if (!ids.length) return null;

  return (
    <section className="meeting-gallery" aria-label={`Фото · ${title}`}>
      <h2>Фото встреч</h2>
      <div className="meeting-gallery-strip" ref={strip} role="group" aria-label="Снимки">
        {ids.map((id, index) => (
          <button key={id} type="button"
            aria-label={`Открыть фото ${index + 1} из ${ids.length}`}
            onClick={() => {
              setSelectedId(id);
              viewer.current?.showModal();
            }}
          >
            <Image src={url(id)} width={480} height={320} unoptimized alt="" />
          </button>
        ))}
      </div>
      <dialog className="meeting-gallery-viewer" ref={viewer} aria-label={`Фото · ${title}`}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            move(event.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      >
        <div className="meeting-gallery-controls">
          <span aria-live="polite">{selected + 1} / {ids.length}</span>
          <button type="button" aria-label="Закрыть фото" onClick={() => viewer.current?.close()}>
            <X aria-hidden />
          </button>
        </div>
        <div className="meeting-gallery-stage"
          onTouchStart={(event) => {
            const touch = event.touches[0];
            touchStart.current = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null;
          }}
          onTouchCancel={() => { touchStart.current = null; }}
          onTouchEnd={(event) => {
            const start = touchStart.current;
            touchStart.current = null;
            if (!start) return;
            const touch = event.changedTouches[0];
            const horizontal = touch.clientX - start.x;
            if (Math.abs(horizontal) > 45 && Math.abs(horizontal) > Math.abs(touch.clientY - start.y)) {
              move(horizontal < 0 ? 1 : -1);
            }
          }}
        >
          <Image src={url(ids[selected])} width={1920} height={1280} unoptimized alt={`${title}, фото ${selected + 1}`} />
        </div>
        {ids.length > 1 && (
          <div className="meeting-gallery-controls meeting-gallery-arrows">
            <button type="button" disabled={selected === 0} aria-label="Предыдущее фото" onClick={() => move(-1)}>
              <ChevronLeft aria-hidden />
            </button>
            <button type="button" disabled={selected === ids.length - 1} aria-label="Следующее фото" onClick={() => move(1)}>
              <ChevronRight aria-hidden />
            </button>
          </div>
        )}
      </dialog>
    </section>
  );
}
