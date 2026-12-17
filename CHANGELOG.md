# Changelog

## [3.9.8] - 2026-12-17

### Changed

- Download All keeps its progress bar moving while it restores your latest submissions, and restores several exercises at once.
- Grading results arrive sooner after a submit, and exercises download faster.
- Opening, running and submitting an exercise asks TMC-langs for its files once instead of each time.

## [3.9.7] - 2026-12-15

### Changed

- Opening an exercise from the sidebar keeps the sidebar showing instead of switching to the Explorer.
- While an answer is being sent, its sidebar row says "Sending…", and after a failed grading it says "Not passed" with the points.
- History marks failed and partly passed submissions, and restoring a backup or a help request says which it is.
- History offers no Restore while you are logged out.
- The submission size view maps the files only when there is more than one.

### Fixed

- Logging in no longer opens the add-course screen twice.
- Sidebar rows no longer move when the sidebar's scrollbar appears or disappears.
- Buttons no longer keep an empty gap where their loading spinner was.
- Course workspaces use VS Code's current name for the setting that keeps Test Results from opening on every run.

## [3.9.6] - 2026-12-15

### Added

- Exercises on courses.mooc.fi carry the numbers the course material gives them, such as 3.4, in the sidebar, the Explorer and messages, and each part's heading leads with its chapter number.
- A part in the sidebar counts the exercises it has that VS Code does not list, such as browser exercises, as "N more not in VS Code".
- courses.mooc.fi may make an answer take longer to send when many are being sent. Submitting and Get Help show "Preparing your answer…" when it is slower than usual, and when it is much slower, why and about how long it takes.

### Changed

- Updated TMC-langs to 0.47.0. Earlier versions of TestMyCode can no longer send answers to courses.mooc.fi.

## [3.9.5] - 2026-12-09

### Added

- Run Program runs a Python exercise's program in a terminal, where you can type its input. It is the first button of the sidebar's exercise block, a ▶ Run above the program's main block, and a button in the editor title bar next to Run Tests. It uses the Python extension when it is installed.
- Right-clicking an exercise or a part in the sidebar opens a menu of what you can do with it, such as Submit, Show Results, Reveal in Explorer View, Copy Exercise Link, or Download All Exercises in Part.
- Opening an exercise from the sidebar or with Open Next Exercise switches to the Explorer and shows the exercise's files. Turn off `testMyCode.revealOpenedExerciseInExplorer` to stay in the sidebar.
- The results screen always has Show Submission in Browser once your submission has been received, even while it is being graded.
- A passed exercise with nothing after it offers Course Home, in the sidebar and on the results screen.

### Changed

- The sidebar's exercise block leads with Run Program (Run Tests for exercises not in Python) and the "…" menu. Run Tests, Exercise Page, Get Help and Model Solution sit below it in two even columns, and Log In to Submit, Next Exercise or Course Home comes last.
- Submit is offered on the results screen after every test run, as the main button when all tests pass. Before a run, it is in the sidebar's "…" menu and the command palette. The editor title bar no longer shows it.
- The pass prompt on the results screen no longer has Not Now.
- Running the tests again clears the old results at once and shows the run in progress, wherever you started it, and the new result is highlighted when it arrives.
- An exercise whose tests all pass but which you have not submitted has its own check mark in the sidebar and the Explorer.
- Every exercise folder in the Explorer has a status marker, with the same symbols and words as the sidebar, and the markers update as soon as anything changes.
- The sidebar says why a submission would be refused, and that Run Tests waits while a submission is graded.
- Clicking an exercise in the sidebar shows a spinner on its row at once, and the open exercise's row is marked.
- Clicking the exercise in the status bar shows it in the sidebar instead of a list of actions.
- The Explorer's TestMyCode menu shows only on exercises, offers the same actions as the sidebar, and hides the ones that do not apply.
- The open course list in the sidebar stands out from what is behind it, and its secondary text is easier to read in every theme. Deadline passed and removed exercises are no longer grayed out.

### Removed

- The points meter and the points text in the sidebar's course bar, course list and part headings. The course home still shows your points.

## [3.9.4] - 2026-12-08

### Added

- A submit whose files are over the exercise's size limit is not sent: the Submission Size screen opens instead, with a map of the files and folders that count, the largest files, and a way to delete what the exercise does not need. Show Submission Size opens it at any time, and a submit that fails for its size offers it.

### Changed

- Updated TMC-langs to 0.46.0.

- The exercises of a courses.mooc.fi chapter you have not unlocked yet are no longer listed, downloaded or kept open: the chapter shows when it opens, and its exercises on this computer are closed until then and come back when it opens. Too many open exercises make VS Code slow.
- The course points on the course home and in the Courses view count every exercise of the course, as the course page does.
- Add Course lists courses.mooc.fi first and keeps tmc.mooc.fi collapsed until you open it or search.
- The course home's exercise names wrap instead of being cut short.
- Details are separated by commas or lines instead of "·".
- Clicking an exercise, Run Tests, Submit and Get Help outside its course workspace open that workspace and the exercise there, instead of opening the file here or asking you to do it.
- Open Course Material scrolls to the exercise.

### Fixed

- Test Results no longer shows another exercise's last run after you submit an exercise you did not test.

## [3.9.3] - 2026-12-07

### Added

- A locked courses.mooc.fi chapter says why in the Courses view and the course home, such as "Closed by your teacher." or "Opens when you have 10 points in chapter 2 (Loops). You have 3." A submit refused for the lock gives the same reason.

### Changed

- courses.mooc.fi exercises done on the course page are no longer listed one by one: each chapter says how many it has, with a link to the course page. Turn on `testMyCode.showBrowserExercises` to list them again; an exercise with one task to answer can then be downloaded, tested and submitted in VS Code. An exercise already on this computer stays listed.
- Updated TMC-langs to 0.44.0.

### Fixed

- Open Next Exercise and the course home's Continue no longer pick an exercise that is done on the course page.
- Submitting an exercise that the teacher has since moved to the course page says so, with a link to the page, instead of failing with an error.

## [3.9.2] - 2026-12-03

### Changed

- Buttons respond at once: a button whose work is running shows a spinner and says what it is doing, and clicking it again waits for that work instead of starting it twice.
- Opening an exercise from the course home opens its files sooner.
- A refresh and a submit running together share one update of the course, and a submission's history stays shown while it reloads.
- Updated TMC-langs to 0.43.2, which accepts compressed responses from both servers.

## [3.9.1] - 2026-11-27

### Fixed

- Add Course no longer lists the tmc.mooc.fi organizations before you log in. Logged out, it shows a single Log In, and lists the courses once you have logged in.

## [3.9.0] - 2026-11-26

This pre-release previews TestMyCode 4, a redesign. Your courses, downloaded exercises and login carry over from 3.5.5.

### New

- **Log in with your MOOC.fi account.** Log In shows a code and opens the MOOC.fi website, where you approve it; no password is typed into VS Code. A login from an earlier version keeps working. Your account shows in the status bar and in VS Code's Accounts menu.
- **Courses view.** The TestMyCode sidebar lists your courses with their parts and exercises, each with its status, points and deadline. Download, open, close, test and submit exercises from their rows. It replaces the My Courses page.
- **Course home.** Each course has a home page listing its exercises by part, with your points and deadlines. It announces new exercises and updates, downloads them, opens the course workspace, and offers Continue with the next exercise to do. It replaces Course Details.
- **Add Course** opens a screen that lists the tmc.mooc.fi organizations, with their courses under them, and a search.
- **Results screen.** A submission's result shows its points and the failing tests first, and suggests one next step: Run Tests, Submit Again or Next. Its History lists earlier submissions and restores one, and Get Help sends your code via paste.
- **Test Results.** Run Tests, now a button in the editor title bar, reports in VS Code's Test Results view, and style warnings show as problems in the exercise's files. When all tests pass, the results screen offers to submit.
- **Get Started walkthrough.** A fresh install opens a walkthrough from logging in to your first submission, ticking off each step as you do it. "TestMyCode: Get Started" reopens it. Updating opens nothing over your work; the status bar says the extension was updated.
- **Status bar.** One item shows whether you are logged in; another shows the open exercise and its points and lists its actions; a spinner shows work running out of sight.
- New settings: `testMyCode.newExercises` chooses whether new exercises are downloaded at once, offered in a notification, or only listed in the course home; `testMyCode.javaHome` sets the JDK Java exercises run with.
- **courses.mooc.fi exams.** A started exam is listed in Add Course; its exercises can be downloaded and submitted until its answers close, and their results show after that.
- The course home shows an exercise's instructions, where its peer or self review stands, a teacher's review with its comments, and a link to the model solution once courses.mooc.fi shows it. A course that has ended says so, and offers the version that continues it.
- Your MOOC.fi account's name and email show in the status bar, the Accounts menu and the account menu. An old tmc.mooc.fi login from an earlier version is shown as one.
- Results of a submission link to its page on courses.mooc.fi, a submission can be cancelled while it uploads, and a grading still running when VS Code restarts can be waited for again.
- After a major update, one notification says what moved and opens the changelog.
- **courses.mooc.fi courses (experimental).** Turn on `testMyCode.experimental.coursesMoocFi` to add the courses you are enrolled in on courses.mooc.fi. It is on by default in pre-release versions and off in stable ones; a course already added keeps working when it is off.

### Changed

- **AI assistance is off in course workspaces.** Besides VS Code's own AI features, a course workspace turns off Copilot, inline suggestions and the AI features of other extensions that a setting controls, and turns them off again if they are switched on. Running tests, submitting and Get Help are refused, saying what to change, while an AI extension that no setting turns off is enabled.
- **Workspace Trust.** TestMyCode now supports Restricted Mode in part ("limited"): an untrusted course workspace still lists, downloads and opens exercises, but does not run tests, submit or share code until you trust it. A course workspace that opens untrusted asks to be trusted through VS Code's own question, and Trust Course Workspace asks again.
- Course workspaces no longer keep their own copy of TestMyCode's settings, so your User settings apply inside them; the copies are removed on the next start.
- Errors say what happened and what to do, with Show Details for the full error and recent log. A failure in a screen shows in that screen instead of in a notification.
- Commands have new names, such as Open Course Home (was Go To Course Details), Delete Generated Files (was Clean Exercise), History (was Download Old Submission), Get Help (was Send Exercise To TMC Paste) and Move Exercises Folder... (was Change TMC Data Path).
- TestMyCode does not run in virtual workspaces, such as a repository opened straight from GitHub.
- TestMyCode now starts with every VS Code window instead of only in course workspaces, so that it can check for the TestMyCode tools, your login and new exercises; while you are logged in it checks for updates every 30 minutes.
- Errors name their cause and next step: a slow or unreachable server, an untrusted certificate, a proxy, a file another program holds, a full disk, a missing Python or JDK, an exercise done only on the course page, or a course you no longer have access to. Error details carry the server's request id.
- A login in another window, or logging out there, is noticed when this window comes to the front, and courses added in another window are kept. A stored course a newer version wrote no longer hides the others.
- Logging out revokes the login at courses.mooc.fi. Uninstalling the extension removes the login on that computer; the exercises stay.
- Switching the screen in the main panel no longer cancels a login waiting for approval.
- Logging in as another account sets the previous account's courses aside with its exercises, and brings them back when it logs in again.
- Moving the exercises folder saves and closes the exercises' editors first, warns about cloud-synced, network and removable folders, and says where the exercises are if the move stops part way.
- Add Course lists again when you come back to it, has a Refresh button, and names a course's language. Palette Add Course opens the same screen.
- Courses that do not allow AI cannot be worked on in editors with AI built in, such as Cursor or Windsurf.
- The log is redacted like Show Details, and starts with the platform, tools version and servers.
- The downloaded TestMyCode tools are checked against checksums built into the extension; an interrupted download resumes, and slow connections have no overall time limit.
- On Windows the TestMyCode tools are kept in the local profile instead of the roaming one, and on musl Linux the musl build is used. A security policy that blocks them is named, with advice to ask IT support.
- VS Code's `http.proxy` settings are passed to the TestMyCode tools.
- Dates in sentences are formatted in English with their time zone. Screens keep focus after actions and dismissals, and the login code is spelled out for screen readers.
- Updated TMC-langs to 0.43.1.

### Removed

- The username and password login (Log In and Show Login Menu commands).
- The My Courses and Welcome pages, and the Action Menu command with its orange button; the exercise's status bar item and the Courses view offer its actions.
- The Ctrl+Shift+T (Run Tests), Ctrl+Shift+C (Close Exercise) and Ctrl+Shift+A (Action Menu) shortcuts, which replaced VS Code's Reopen Closed Editor, terminal Copy and Toggle Block Comment. To keep one for running tests, bind "TestMyCode: Run Tests" in Keyboard Shortcuts.
- The Insider Version setting (`testMyCode.insiderVersion`). Pre-release versions are now installed with VS Code's "Switch to Pre-Release Version".

### Requirements

- VS Code 1.100 or later.

## [3.5.5] - 2026-10-30

- Fixed the exercise panel getting stuck on "Loading TestMyCode..." when it had been hidden and reopened before its contents arrived.
- Fixed submissions failing with "Access is denied (os error 5)" on Windows once an exercise had been submitted before.
- Fixed overlapping test runs and submissions for the same exercise racing each other against the same directory; duplicate attempts are now rejected with a notification.
- Fixed exercises downloaded on Windows missing their `.tmcproject.yml`, which left files the exercise lists as student files out of submissions, by updating TMC-langs to 0.39.9.
- Fixed exercise commands acting on an unrelated exercise when the active file was on a different drive than the exercises.
- Fixed opening the course workspace that is already open asking to close it and reloading the window.
- Fixed cleaning a file or folder from the explorer not cleaning the exercise it belongs to.

## [3.5.4] - 2026-10-01

- Course workspaces now turn off VS Code's AI features.

## [3.5.3] - 2026-06-12

- Fixed the extension failing to start on VS Code 1.123 and later (Windows) when the CLI was downloaded or redownloaded, caused by its checksum file being read before the download had finished.

## [3.5.2] - 2026-06-12

- Fixed unnecessary CLI redownload on every startup caused by case-sensitive checksum comparison

## [3.5.1] - 2025-11-20

- Fixed CLI hash comparison on Windows
- Improved error messages on failure to run CLI

## [3.5.0] - 2025-10-09

- Improved exercise submission packaging to avoid overly large archives
- Improved extension data migration from one version to the next

## [3.4.2] - 2025-08-21

- Fixed unnecessary dynamic library dependency causing errors when the library was missing on the user's computer.

## [3.4.1] - 2025-08-21

- Fixed Python exercises including venv directories when packaging.

## [3.4.0] - 2025-07-17

- Improved error handling during initialization.
- Added shasum check for langs CLI executable.

## [3.3.0] - 2025-04-03

- Added command `tmc.logs` for opening the logs with a corresponding option in the extension menu.
- Added command `tmc.debug` that resets the logs before opening them in a file.

## [3.2.1] - 2025-03-11

- Improved error reporting when initialising the extension fails.

## [3.2.0] - 2025-02-25

- Test results now contain style warnings or errors for applicable exercises.

## [3.1.1] - 2025-02-21

- Improved error messages and logging.

## [3.1.0] - 2024-12-17

- Fixed downloading old submissions for C# exercises
- Fixed error messages not displaying in some cases when running tests
- Sort dialogue of old submissions by date
- Bumped TMC-langs version to 0.37.0

## [3.0.6] - 2024-11-07

- Added a warning for a large number of open exercises

## [3.0.5] - 2024-10-29

- Bumped TMC-langs version to 0.36.4
- Fixed issues with file locking on certain platforms
- Fixed the current file not refreshing when resetting an exercise

## [3.0.4] - 2024-08-29

- Bumped TMC-langs version to 0.36.3
- .csproj files are no longer included when submitting C# exercises
- Set the minimum supported VSCode version to 1.86.0 (released in January 2024)
- Fixed the TMC-langs CLI's permissions being set to 111

## [3.0.3] - 2024-02-26

- Fixed missing "Send solution to server" button when tests are ran successfully
- Fixed running tests for exam exercises not working correctly

## [3.0.2] - 2024-02-22

- Bumped TMC-langs version to 0.36.1
- Added a notice about the data collected by the extension

## [3.0.1] - 2024-01-25

- Redesigned the user interface
- Fixed a bug when changing the exercise directory on Windows
- Bumped TMC-langs version to 0.36.0

## [2.2.4] - 2023-10-10

- Improved error reporting when fetching and updating exercises
- Improved extension update procedure to be more robust against interrupted updates

## [2.2.3] - 2023-10-05

- Fixed another "Empty Langs Response Error" that would sometimes occur after submitting an exercise.

## [2.2.2] - 2023-09-13

- Fixed an "Empty Langs Response Error" that would sometimes occur after submitting an exercise.

## [2.2.1] - 2023-09-11

- Bumped TMC-langs version to 0.35.0.
- The `Open` button in the course exercise list will now download the exercises if they don't exist locally.
- Removed the `Download` button in the course exercise list.
- Added more logging.
- Fixed an issue that caused the extension to not work on ARM64 MacOS with ARM64 Java.

## [2.2.0] - 2023-08-23

Pre-release testing version.

## [2.1.5] - 2022-08-29

### Changed

Bumped TMC-langs to version 0.25.2.

## [2.1.4] - 2022-08-29

### Changed

Reverted TMC-langs back to version 0.23.2.

## [2.1.3] - 2022-08-26

#### Added

- Support for C# exercises that use .NET 6.0.

#### Changed

- Bumped TMC-langs to version 0.25.1.

## [2.1.2] - 2021-11-24

#### Changed

- Bumped TMC-langs to version 0.23.2.

#### Fixed

- TMC-langs: Download old submission to fallback to template download if 403 encountered (e.g. exam mode) when fetching users' old submissions.

## [2.1.1] - 2021-10-04

#### Added

- Better support for MacOS Big Sur.

#### Changed

- Bumped TMC-langs to version 0.23.1.

## [2.1.0] - 2021-07-05

#### Added

- Exercise decorations: Show completed, expired, partially completed and missing in course workspace file tree.
- Automatically download old submission (disabled since version 2.0.0).

#### Changed

- Bumped TMC-langs to version 0.21.0-beta-4.
- Moved Extension Settings behind VSCode Settings API. [Read more...](https://code.visualstudio.com/docs/getstarted/settings)
- Moved TMC folder selection to My Courses page.

#### Removed

- Custom Settings webview.

#### Security

- Updated dependencies.

## [2.0.3] - 2021-06-28

#### Fixed

- Bug when migrating Session state that caused extension to fail initialization in some cases.

## [2.0.2] - 2021-04-13

#### Fixed

- Prevent extension from immediately restarting after `Wipe all extension data` command.

#### Removed

- Timeout from most TMC-Langs processes to avoid issues with slow connections.

#### Security

- Updated dependencies.

## [2.0.1] - 2021-03-11

#### Fixed

- Broken light theme icons after lowest supported VS Code version bump.
- Missing logs when compile fails due to compile error.

#### Security

- Updated dependencies.

## [2.0.0] - 2021-03-07

#### Changed

- Major changes to exercise workspace management logic.
- Drastically improved exercise downloading performance.
- Improved logic when changing exercise data location.
- Improved usage of `Wipe all extension data` command.
- Technical improvements to settings page.
- Bumped lowest supported VS Code version from 1.40.0 to 1.52.0.
- TMC-langs and exercise workspace files are now stored always in a consistent location.
- Bumped TMC-langs to version 0.11.1.
- MacOS 11 to use x86 build of TMC-langs for now.

#### Fixed

- Don't try to recommend unavailable extensions on VSCodium.

#### Removed

- Automatically download old submission temporarily.
- Authentication status migration from versions below 1.0.
- Fake OK-buttons from notifications to follow new extension guidelines.

#### Security

- Updated dependencies.

## [1.3.4] - 2020-11-10

#### Changed

- Bumped TMC-langs to version 0.6.5.
- Updated all dependencies.

## [1.3.3] - 2020-11-06

#### Changed

- Bumped TMC-langs to version 0.6.3.

## [1.3.2] - 2020-11-05

#### Changed

- Bumped TMC-langs to version 0.6.2.

## [1.3.1] - 2020-11-03

#### Changed

- Rolled TMC-langs back to version 0.4.1.

## [1.3.0] - 2020-11-03

#### Added

- _Open TMC Exercises Folder_ button to TMC TreeView.
- Show warning message if running tests using too old Python version.
- Hint about possible Antivirus conflict if the extension fails to start.
- Arm64 build of TMC-langs for Mac OS.
- [Pylance](https://marketplace.visualstudio.com/items?itemName=ms-python.vscode-pylance) to recommended Python extensions.

#### Changed

- Reworked caching for TMC API data.
- Bumped TMC-langs to version 0.6.1.
  - Fixes path issues with some Python libraries when running tests on Windows.

#### Fixed

- Updateable exercises notification didn't disappear from Course Details page in some circumstances.

#### Security

- Updated dependencies.

## [1.2.0] - 2020-10-01

#### Added

- Option in settings to toggle automatic exercise updates.

#### Changed

- Exercise updates are now done automatically by default.

## [1.1.1] - 2020-09-29

#### Changed

- Bumped TMC-langs to version [0.4.1](https://github.com/rage/tmc-langs-rust/releases/tag/0.4.1).

## [1.1.0] - 2020-09-21

#### Added

- Handle logout when token has expired.
- Log out user if token is invalid.
- Run TMC Actions for exercises when right clicking exercise folders or files in the explorer view.
  - This way .ipynb notebooks can be tested and submitted more easily.
- Buttons to clear new exercises buffer from notification or course card.
- Inform user if TMC Extension is too old.
- Access to course details page from the TMC Tree Menu.
- Refresh button to fetch course and exercise updates in TMC Tree View.

#### Changed

- Technical improvements to Login page.
- Technical improvements to TMC TreeView menu.
- Bumped TMC-langs to version 0.4.0.
- Exam mode in submissions handled by TMC-langs.
- Distinguish between disabled courses and access denied for TMC-langs commands.
- Use course title instead of course name.

#### Security

- Updated dependencies.

## [1.0.1] - 2020-09-01

#### Fixed

- Prevent losing exercise data if update fails at a bad time.
- Broken image in Welcome view on some file systems.

## [1.0.0] - 2020-08-27

#### Added

- VSCode command for checking for exercise updates.
- Open logs folder button to Settings page.
- _Need Help?_ option on TMC Submission Result view.
- When downloading an exercise, download last submission by default.
  - Default behavior can be changed in Settings.

#### Changed

- Show some TMC-VSCode commands only when logged in.
- Bumped TMC-langs Rust to version 0.1.0.
- VSCode Python Interpreter path passed to TMC-langs Rust.
- All API Requests handled externally by TMC-langs Rust.
- Exercise related actions use TMC-langs Rust.
- TMC-langs commands to obfuscate sensitive details from TMC logs.
- Technical improvements to My Courses page.
- Remove obsolete "closed-exercise" folder from tmcdata if empty.

#### Removed

- Temporarily removed _Show submission in browser_ button in Submission Queue view.
- Download of AdoptOpenJDK if Java not present in system.
- Download of TMC-langs Java CLI .jar file.

## [0.10.0] - 2020-08-10

#### Added

- Welcome page, displayed when major or minor version changes.
- VSCode Commands for most TMC actions.
- VSCode Command for wiping all extension data.
- Extension recommendations for course workspaces based on file language in workspace.
- Possibility to download individual exercises in Course Page.

#### Changed

- Bumped TMC-langs Rust to version 0.1.17-alpha.
- Local exercise tests runs with TMC-langs Rust.
- Course specific workspaces using VSCode Multi-root workspaces.
- Need to close TMC Workspace if moving TMC Data from Settings.
- Insider: Python executable path passed to TMC-langs Rust.
- Insider: Most API Request handled externally by TMC-langs Rust.
- Insider: Handle login and logout externally by TMC-langs Rust.
- Insider: Exercise related actions uses TMC-langs Rust.

#### Fixed

- Remove old Rust CLI versions.
- Clear new exercise only when download succeeded for given exercise.

#### Removed

- Insider notification on extension activation.

#### Security

- Updated dependencies.

## [0.9.2] - 2020-07-21

#### Fixed

- Status of new exercises was displayed as expired.

## [0.9.1] - 2020-07-16

#### Changed

- Log level to verbose if insider.

#### Fixed

- Quote TMC Rust cli path in command.

## [0.9.0] - 2020-07-15

#### Added

- [Insider](https://github.com/rage/tmc-vscode/blob/master/docs/insider.md) version support.

#### Changed

- Insider: Use TMC Langs Rust when running local tests.

#### Fixed

- Not to check for new exercises or updates if logged out.

## [0.8.3] - 2020-07-08

#### Fixed

- Refresh button was using cache data.

## [0.8.2] - 2020-07-07

#### Added

- Support for disabled courses.
- Refresh button to course details page.
- Show material URL in course details if defined.

#### Changed

- After resetting an exercise or downloading an old submission, reopen the active file.
- Improvements to move TMC data folder operation and cleanup.
- No longer auto-open exercise lists when starting a download.
- Less pronounced hover effect on clickable cards.

#### Fixed

- Data validation to not clear new exercises array and notification delay for courses.
- Don't remove .vscode/settings.json in TMC workspace.

## [0.8.0] - 2020-06-30

#### Added

- Exam mode.

#### Changed

- All exercise downloads are now displayed with a progress notification.
- "No deadline" text is shown only if there are no deadlines in a group of exercises.
- Expand verbose logging for the extension.
- TMC Langs executable version bumped to 0.8.5.

#### Removed

- Exercise Download Progress page.

#### Fixed

- Hide update exercises notification in Course View after pressing the button.
- Error handling when attempting to send an expired exercise to TMC Paste.
- Data validation to not remove user data if an API error was received.
- Restore Course Details webview properly after the page had been hidden.
- 0.8.1 Hotfix: Validation issue on old user courses when receiving Authorization error.

## [0.7.1] - 2020-06-24

#### Changed

- Darker disabled buttons.
- Enable python.terminal.executeInFileDir for TMC Workspace.

#### Fixed

- Problem showing HTML characters in TMC Test Results.
- Disabled 'Open all' button if no exercises downloaded.

## [0.7.0] - 2020-06-23

#### Added

- Hide/show exercise meta files. Hidden by default, can be changed in TMC Settings.
- Provide an easy access from TMC Settings to change where webviews are opened.
- Notify user if couldn't fetch API data on course page.

#### Changed

- TMC Test Results and Submission pages are recycled after usage.

#### Fixed

- User-defined Workspace Folder settings were automatically being deleted.
- TMC Langs logs not appearing if test results (.tmc_test_results.json) can't be found.
- Problem showing error messages with backslashes in TMC Test Results.

## [0.6.3] - 2020-06-18

#### Added

- Show logs button to settings.
- 30min timer to poll for new exercises and updates for My courses.

#### Changed

- 0.6.4 Hotfix: Bumped TMC-Langs version to 0.8.2.
- TMC-Langs process timeout increased to two minutes.

#### Removed

- Exercise result parsing (now handled by TMC-Langs)

#### Fixed

- Course page 'Update exercises' button.

## [0.6.0] - 2020-06-17

#### Added

- Server submission button even when some tests fail.

#### Changed

- Redesigned course detail page.

#### Removed

- Download exercises page.
- Obsolete information from readme.

#### Fixed

- Faulty API data when downloading old submissions.
- 0.6.2 Hotfix: Broken course detail page scripts in production build.

## [0.5.2] - 2020-06-12

#### Added

- Parsing to test names within displayed test results.
- Filter out 'False is not true' from the start of failed test messages.

#### Changed

- By default, show only one locally failed test.
- API Endpoint for fetching old submissions.
- Reduced local test process timeout to 15 seconds.

#### Fixed

- Missing whitespace when showing test results.
- Regression: Closed exercises were not re-opened after updating.

#### Security

- Updated dependencies.

## [0.5.0] - 2020-05-14

#### Added

- Icons for running tests and opening TMC menu.
- Output channel for logging extension status information.
- User able to choose extension logging level in settings (default: Errors).

#### Fixed

- Resolve errors if data was removed externally while the extension was running.

## [0.4.1] - 2020-05-08

#### Changed

- Remove data of missing exercises when deleting course from My courses.

#### Fixed

- Closing temporary webview didn't work properly in some cases.
- Some areas were not reflecting the previous displayed course name change.

## [0.4.0] - 2020-05-05

#### Added

- Download and use standalone Java on Windows and Linux if java is missing from system.
- User can abort running TMC test process.
- Abort running TMC test process after 180 seconds.

#### Changed

- My courses now shows proper course name.
- Course details now shows proper course name.

#### Fixed

- Running local tests in background didn't show test results.

## [0.3.0] - 2020-04-27

#### Added

- Can change location of TMC data in settings.
- Checks if new exercises or updates are available for user's courses.
- Can download old submissions for exercises.
- Offer help to user if some local tests fail.

#### Changed

- TMC Langs executable version bumped to 0.7.17.
- Downgraded required VSCode version to 1.40.

## [0.2.0] - 2020-03-30

#### Added

- Send code to TMC Paste.
- Dropdown menu for TMC Commands next to run tests button.

#### Changed

- Limited download concurrency when downloading many exercises.
- Calculate course progress based on points.
- Show soft deadline for exercises if exists.
- Show errors related to user actions in webview panel.
- More convenient yes/no dialog for most prompts.

#### Fixed

- Workspace watcher path error on Windows.
- Error on exercise completion checking.

## [0.1.2] - 2020-03-19

#### Added

- TMC-Readme.txt in the TMC workspace.
- Marketplace icon.

#### Fixed

- Data validation issue with very old courses in the HY organization.

## [0.1.1] - 2020-03-18

#### Changed

- Faster deadline fetch in My Courses-view.
- Improved button styles in course details and downloads views.
- Improved exercise status tracking to account for missing exercises.

#### Fixed

- Missing breadcrumb in Exercise Download-view.
- Unlockable exercises couldn't be downloaded.

## [0.1.0] - 2020-03-17

#### Added

- Logging in with TMC account.
- Adding and removing courses.
- Downloading exercises.
- Opening extension's workspace.
- Opening and closing exercises in extension's workspace.
- Running exercise tests locally.
- Submitting a solution to TMC server.
- Resetting current active exercise.
- Course overview with a progress bar and next deadline.
