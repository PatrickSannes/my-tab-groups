# Mijn tabgroepen / My tab groups

A Chrome extension that keeps your tabs organised in tab groups. You work in one group at a time. All its tabs are remembered and come back with one click.

*Nederlands: een Chrome-extensie die je tabs per groep ordent en onthoudt. De zijbalk is in het Nederlands en Engels.*

## What it does

- **Open and park:** opening a group brings back all its tabs, in the same order. Parking saves the group and closes it.
- **One group at a time:** opening another group parks the previous one. Per group you can choose "Can stay open".
- **New tabs join in:** a new tab is added to the group you are working in.
- **Normal Chrome:** one button parks everything. You can also hide your normal tabs without closing them.
- **Recently closed:** restore a tab you closed by accident, or remove it from the list.
- **Your own names and colours:** rename groups, choose colours and keep a group on top.
- **Dutch and English.**

You start with two groups, General and Private. Add your own for each subject, project or hobby.

## Install from this repository

1. Download or clone the repository.
2. Open `chrome://extensions` and turn on Developer mode.
3. Choose "Load unpacked" and select the `extension` folder.
4. Open the side panel with the toolbar icon or Alt+T (Option+T on a Mac).

Requires Chrome 116 or later. Removing the extension also removes the saved groups.

## Privacy

Everything stays on your own computer. See [PRIVACY.md](PRIVACY.md).

## Permissions

| Permission | Why |
| --- | --- |
| `tabs` | Read the address and title of tabs, to save and restore them |
| `tabGroups` | Create, name, colour and collapse tab groups |
| `storage` | Save groups and settings on this computer |
| `sidePanel` | Show the side panel |
| `scripting` | Colour the tab icons, only if you turn that on |
| All websites (optional) | Only requested if you turn on coloured tab icons |

## Licence

[MIT](LICENSE)
