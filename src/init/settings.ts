import * as vscode from "vscode"

import type { ReadyActionContext } from "../actions/types"
import { refreshEverything } from "../commands/refreshEverything"
import { TmcPanel } from "../panels/TmcPanel"
import { Logger } from "../utilities"

export function registerSettingsCallbacks(actionContext: ReadyActionContext): void {
  const { settings } = actionContext
  const { workspaceManager } = actionContext.startup

  settings.onChangeHideMetaFiles = async (hide): Promise<void> => {
    await workspaceManager.excludeMetaFilesInWorkspace(hide)
  }
  settings.onChangeShowBrowserExercises = (): void => {
    // The course home follows the Courses view's renders.
    actionContext.coursesTree.refresh()
    // Which exercises stored courses mark as done on the course page depends on the setting.
    void refreshEverything(actionContext, { silent: true, isQueuedWhenBusy: true }).catch((e) =>
      Logger.error("Refreshing courses after the browser exercises setting changed failed.", e),
    )
  }
  applyContextKey(settings.isCoursesMoocFiEnabled())
  settings.onChangeCoursesMoocFiEnabled = (isEnabled): void => {
    applyContextKey(isEnabled)
    TmcPanel.reloadAddCourse()
  }
}

function applyContextKey(isEnabled: boolean): void {
  void vscode.commands.executeCommand("setContext", "test-my-code:CoursesMoocFi", isEnabled)
}
