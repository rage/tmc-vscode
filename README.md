[![Extension tests](https://github.com/rage/tmc-vscode/actions/workflows/test.yml/badge.svg)](https://github.com/rage/tmc-vscode/actions/workflows/test.yml)
[![Build and Upload](https://github.com/rage/tmc-vscode/actions/workflows/build-and-upload.yml/badge.svg)](https://github.com/rage/tmc-vscode/actions/workflows/build-and-upload.yml)
[![Code scanning](https://github.com/rage/tmc-vscode/actions/workflows/codeql-analysis.yml/badge.svg)](https://github.com/rage/tmc-vscode/actions/workflows/codeql-analysis.yml)

# TestMyCode for Visual Studio Code

This extension provides [TestMyCode](https://tmc.mooc.fi/) integration for Visual Studio Code. Students can download, complete and submit course exercises directly from the editor.

The source code for the extension is available at https://github.com/rage/tmc-vscode. The extension also utilises an additional command line tool, `tmc-langs-rust`, the source code of which is available at https://github.com/rage/tmc-langs-rust.

## Prerequisites

- Visual Studio Code version 1.100 or above
- A [courses.mooc.fi](https://courses.mooc.fi/) account
- Course-specific system environment

## Getting started

Instructions on how to install and use the extension in Visual Studio Code can be found [here](https://www.mooc.fi/en/installation/vscode).

After installing, the **Get Started with TestMyCode** walkthrough takes you from logging in to your first submission. Reopen it any time with **TestMyCode: Get Started** from the Command Palette.

### Commands

Every command is in the Command Palette under **TestMyCode**. While an exercise file is open, Run Tests is in the editor's title bar, with Run Program for a Python exercise, and the exercise's item in the status bar lists the other exercise actions.

## Data collected by the extension

The extension does not have trackers or telemetry. It’s open source, and anyone can verify what it does. See: https://github.com/rage/tmc-vscode.

If you choose to submit your answer to a programming exercise to be graded to our server, the extension will send us the folder of that specific exercise. This folder contains only your solution to the exercise, and no other files are sent. This information will also include the language the server should use for error messages. The error message language is currently your computer’s locale. We may check the answers you submit for plagiarism, and we may use the IP address of the computer that submitted the exercise for blocking spam and preventing abuse.

The same applies if you choose to share your solution with other students via the tmc.mooc.fi or courses.mooc.fi paste.

When you interact with our server, e.g. log in, download, or submit exercises, we will send the version of this plugin in the requests. This is used for blocking outdated and potentially misbehaving plugin versions.

## Contributing

Please refer to [this document](CONTRIBUTING.md).

## Credits

The project started as a Software Engineering Lab project at the [University of Helsinki CS Dept.](https://www.cs.helsinki.fi/home/).  
Currently it is being maintained by the [Agile Education Research group](https://www.cs.helsinki.fi/en/rage/).

### Original developers

- Samuli Ahlqvist [samp3](https://github.com/samp3)
- Jesse Anttila [jesseanttila-cai](https://github.com/jesseanttila-cai)
- Jori Lampi [jolampi](https://github.com/jolampi)
- Heikki Pulli [hegepi](https://github.com/hegepi)
- Sebastian Sergelius [sebazai](https://github.com/sebazai)

### Client

- Henrik Nygren [nygrenh](https://github.com/nygrenh)
