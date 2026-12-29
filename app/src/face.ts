// アバターの顔。見た目は avatars/ にあり、ここでは印だけを付ける（印の意味は avatars/README.md）
/// <reference types="vite/client" />
import type { State } from "./conductor.ts";

const drawings = import.meta.glob<string>("../avatars/*/face.svg", { query: "?raw", import: "default", eager: true });
import "../avatars/common.css";
import.meta.glob("../avatars/*/face.css", { eager: true });

export class Face {
  private readonly box: HTMLElement;
  /** 声の大きさ。0から1 */
  private readonly level: () => number;

  constructor(box: HTMLElement, level: () => number) {
    this.box = box;
    this.level = level;
  }

  get state() {
    return this.box.dataset.state as State | "sleeping";
  }

  /** アバターを替える */
  wear(id: string) {
    if (this.box.dataset.avatar === id) return;
    this.box.dataset.avatar = id;
    this.box.innerHTML = drawings[`../avatars/${id}/face.svg`];
  }

  show(state: State | "sleeping") {
    const wasTalking = this.state === "talking";
    this.box.dataset.state = state;
    if (state === "talking" && !wasTalking) requestAnimationFrame(this.moveMouth);
  }

  /** 声が聞こえている間だけ、印を付ける */
  hearing(active: boolean) {
    this.box.toggleAttribute("data-hearing", active);
  }

  private moveMouth = () => {
    if (this.state !== "talking") return;
    this.box.style.setProperty("--mouth", String(this.level()));
    requestAnimationFrame(this.moveMouth);
  };
}
