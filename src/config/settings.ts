import * as vscode from "vscode"

import { Logger, LogLevel } from "../utilities/logger"

/**
 * `testMyCode.newExercises`: download them, ask with a notification, or only list them in the
 * sidebar.
 */
export type NewExerciseHandling = "download" | "ask" | "courseHome"

/**
 * Reads the extension's settings, and follows the changes the rest of the extension must
 * act on.
 *
 * Every read is VS Code's effective value, so a course workspace never shadows what the
 * student sets in their User settings unless they set it for the workspace themselves.
 */
export default class Settings implements vscode.Disposable {
  private _onChangeHideMetaFiles?: (hide: boolean) => void
  private _onChangeCoursesMoocFiEnabled?: (isEnabled: boolean) => void
  private _onChangeShowBrowserExercises?: () => void

  private _disposables: vscode.Disposable[]

  public constructor() {
    this._disposables = [
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("testMyCode.logLevel")) {
          Logger.configure(this.getLogLevel())
        }
        if (event.affectsConfiguration("testMyCode.hideMetaFiles")) {
          this._onChangeHideMetaFiles?.(this.getHideMetaFiles())
        }
        if (event.affectsConfiguration("testMyCode.experimental.coursesMoocFi")) {
          this._onChangeCoursesMoocFiEnabled?.(this.isCoursesMoocFiEnabled())
        }
        if (event.affectsConfiguration("testMyCode.showBrowserExercises")) {
          this._onChangeShowBrowserExercises?.()
        }
      }),
    ]
  }

  /** Called with `testMyCode.hideMetaFiles`'s new value whenever it changes. */
  // oxlint-disable-next-line accessor-pairs -- write-only callback registration API
  public set onChangeHideMetaFiles(callback: (hide: boolean) => void) {
    this._onChangeHideMetaFiles = callback
  }

  /** Called with {@link isCoursesMoocFiEnabled}'s new value whenever the setting changes. */
  // oxlint-disable-next-line accessor-pairs -- write-only callback registration API
  public set onChangeCoursesMoocFiEnabled(callback: (isEnabled: boolean) => void) {
    this._onChangeCoursesMoocFiEnabled = callback
  }

  /** Called whenever {@link getShowBrowserExercises} changes. */
  // oxlint-disable-next-line accessor-pairs -- write-only callback registration API
  public set onChangeShowBrowserExercises(callback: () => void) {
    this._onChangeShowBrowserExercises = callback
  }

  public dispose(): void {
    this._disposables.forEach((x) => x.dispose())
  }

  public getLogLevel(): LogLevel {
    return Settings._configuration().get<LogLevel>("logLevel", LogLevel.Errors)
  }

  public getHideMetaFiles(): boolean {
    return Settings._configuration().get<boolean>("hideMetaFiles", true)
  }

  public getDownloadOldSubmission(): boolean {
    return Settings._configuration().get<boolean>("downloadOldSubmission", true)
  }

  /** What a background refresh does with the new exercises it finds. */
  public getNewExerciseHandling(): NewExerciseHandling {
    const handling = Settings._configuration().get<string>("newExercises", "download")
    return handling === "download" || handling === "courseHome" ? handling : "ask"
  }

  public getAutomaticallyUpdateExercises(): boolean {
    return Settings._configuration().get<boolean>("updateExercisesAutomatically", true)
  }

  /** The JDK directory Java exercises run with, or `""` for the one on `PATH`. */
  public getJavaHome(): string {
    return Settings._configuration().get<string>("javaHome", "").trim()
  }

  /** VS Code's own proxy settings (`http.proxy`, `http.noProxy`), which the CLI cannot read. */
  public getHttpProxy(): { proxy: string; noProxy: string[] } {
    const http = vscode.workspace.getConfiguration("http")
    return {
      proxy: http.get<string>("proxy", "").trim(),
      noProxy: http.get<string[]>("noProxy", []),
    }
  }

  /**
   * Whether the student can add courses.mooc.fi courses (`testMyCode.experimental.coursesMoocFi`).
   * Courses already added keep working either way.
   */
  public isCoursesMoocFiEnabled(): boolean {
    return Settings._configuration().get<boolean>("experimental.coursesMoocFi", false)
  }

  /**
   * Whether the sidebar lists the exercises meant for the course page
   * (`testMyCode.showBrowserExercises`) rather than only counting them, and tmc-langs works on
   * those it can (`--allow-browser-exercises`).
   */
  public getShowBrowserExercises(): boolean {
    return Settings._configuration().get<boolean>("showBrowserExercises", false)
  }

  /**
   * Whether opening an exercise also shows its files in the Explorer
   * (`testMyCode.revealOpenedExerciseInExplorer`).
   */
  public getRevealOpenedExerciseInExplorer(): boolean {
    return Settings._configuration().get<boolean>("revealOpenedExerciseInExplorer", true)
  }

  private static _configuration(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration("testMyCode")
  }
}
