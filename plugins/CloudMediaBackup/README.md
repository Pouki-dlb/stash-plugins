# Cloud Media Backup

**Back up the scenes and galleries of your choice to Mega. (Beta)**

My NAS can survive two dead disks, but not a fire or a burglary. And RAID on its own is not a backup. Still, I didn't want to send my whole library to the cloud, because that gets expensive fast. So I made a plugin that only backs up what I care about most.

You write rules, and the plugin uploads the matching files to Mega. For example:

- every scene and gallery with a performer rated 5 stars;
- scenes from your favorite studios, in 1080p or better;
- scenes you took the time to add markers to;
- everything with your "hard to find" tag, except files over 10 GB.

When your library or your rules change, the next sync uploads what is missing and removes what no longer matches. Nothing stops you from writing a rule that covers your entire library either.

I made it for myself. It works well here, so I'm sharing it, but **this is a beta**: read the "Compatibility" section before installing it.

![The plugin page](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/refs/heads/main/sources/CloudMediaBackup/images/main%20page.png)

## What it backs up, and what it doesn't

**Yes:** scene and gallery files (zips or folders) and, if you want, the subtitles and funscripts stored next to your scenes.

**No:** the Stash database, its configuration and the generated files (previews, sprites, covers). You need to back those up some other way. Images that are not in any gallery are not supported.

## Compatibility

### Cloud services

| Service | Status |
| --- | --- |
| ![](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/refs/heads/main/sources/CloudMediaBackup/images/mega.png) Mega | Supported |

It is the only one for now: the plugin refuses the others. Technically, it could work with most of the [services rclone supports](https://rclone.org/overview/), since rclone does the uploading. But each one has its quirks (refused file names, duplicates, no rubbish bin...) and has to be tested first. **Tell me which ones you would like to see supported, and I'll see if I can add them in a future update.**

### Systems

In theory, Cloud Media Backup should work in every environment Stash supports, as long as the dependencies (listed below) are installed. But since this is a beta and I can't test everywhere (macOS in particular), I'd rather be cautious. **All feedback is welcome, including when everything works.**

| System | Status |
| --- | --- |
| Raspberry Pi OS 64-bit (Raspberry Pi 4) | Tested, this is what I run it on |
| Other Linux | Should work, especially on Debian and Ubuntu: Raspberry Pi OS is based on Debian. Not tried yet |
| Windows | Automated tests pass, not yet tried with a real Stash and a real Mega account |
| macOS | Not tested. I don't have the hardware |
| Docker | Not tested. I don't know this tool at all |

The setup guide gives the commands for all of these, but I couldn't try them all. If one of them is wrong, please tell me.

## Installation

You need:

- Stash 0.32
- Python 3.9 or later
- [rclone](https://rclone.org/downloads/) 1.76 or later. The version shipped by Debian and Raspberry Pi OS is too old, use the one from rclone.org
- a Mega account

Then:

1. In Stash: **Settings > Plugins > Available Plugins > Add Source**
2. Paste this address: `https://pouki-dlb.github.io/stash-plugins/main/index.yml`
3. Tick Cloud Media Backup and click Install
4. Reload the page, click the cloud in the top bar and follow the steps. The setup guide checks the dependencies and tells you what to do if one is missing.

You connect to Mega with `rclone config`, in a terminal, so the plugin never sees your password.

![The setup guide](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/refs/heads/main/sources/CloudMediaBackup/images/setup.png)

## How to use it

1. Add a rule and save.
2. Run a **Dry run**. It changes nothing, and writes the list of what would be uploaded and removed to the Stash logs.
3. If the list looks right, run **Sync**.

The first time, try a rule that only matches two or three small files.

**A sync occupies the Stash task queue.** Scans and generation wait until it is done, and a first upload can take days. You can set a maximum duration: the sync then stops cleanly, and the next one carries on with the remaining files.

### Uploading several files at once

The **Simultaneous uploads** setting is the number of files sent at the same time, from 1 to 8 (2 by default). It may look pointless, since all the uploads share the same connection. Yet here is what I measured at home, with large files, on a Raspberry Pi 4:

| Simultaneous uploads | Total speed | CPU |
| :---: | --- | --- |
| 1 | 17 MiB/s | about 16% |
| 3 | 44 MiB/s | about 65% |
| 4 | 52 MiB/s | about 75% |
| 5 | no faster | busier |

**Why it is faster:** rclone cuts each file into chunks and, for Mega, it waits for one chunk to arrive before sending the next. A single file therefore spends part of its time waiting, and the connection is not fully used. With several files, some move forward while the others wait.

**Why it doesn't always work:** as soon as the connection, the disk, the CPU or Mega reaches its limit, one more upload brings nothing: they all share the same speed. And since files are encrypted before they are sent to Mega, each extra upload also keeps the CPU busier.

So the right number depends on your setup. Start with 2, go up one at a time, and stop when the total speed shown during the sync no longer increases.

## Rules

A rule covers scenes, galleries or both. A file has to meet all the conditions of a rule to be backed up. If you write several rules, matching one of them is enough. A file that matches several rules is only uploaded once.

The available conditions:

| Family | Conditions | Applies to |
| --- | --- | --- |
| Performer | picked from a list, favorite, rating, tag, gender, number of performers | scenes and galleries |
| Studio | picked from a list, favorite, rating | scenes and galleries |
| Content | rating, tags, organized | scenes and galleries |
| Content | group, O-counter, play count, has markers | scenes |
| Date | release date | scenes and galleries |
| Technical | resolution, file size, path | scenes and galleries |
| Technical | duration, codec | scenes |
| Gallery | number of images, zip or folder, photographer | galleries |

![Choosing the conditions](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/refs/heads/main/sources/CloudMediaBackup/images/filters.png)

Each rule shows how many scenes and galleries it matches, and their total size. This count ignores any exclusions.

![An active rule](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/refs/heads/main/sources/CloudMediaBackup/images/rule.png)

You can also write **exclusions**, which win over the rules. The available conditions are the same as for the rules. Exclusions take priority over the rules.

Finally, on the page of a given scene or gallery, you can choose "Always back up" or "Never back up". That choice wins over everything else.

![Individual choice](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/refs/heads/main/sources/CloudMediaBackup/images/individual.png)

So the order of priority is: individual choice > exclusions > rules.

If your Mega account doesn't have enough free space, the first rules in the list are served first.

## The clouds on the cards

| Cloud | Meaning |
| :---: | --- |
| ![Green, with a check mark](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/main/sources/CloudMediaBackup/images/cloud-backed-up.png) | Backed up |
| ![Blue, with an arrow](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/main/sources/CloudMediaBackup/images/cloud-waiting.png) | Waiting for upload. |
| ![Orange, with a minus sign](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/main/sources/CloudMediaBackup/images/cloud-to-remove.png) | Will be removed from Mega by the next sync |
| ![Red, with an exclamation mark](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/main/sources/CloudMediaBackup/images/cloud-failed.png) | The last upload failed |
| ![Grey, with a cross](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/main/sources/CloudMediaBackup/images/cloud-not-found.png) | Selected, but the file was not found on disk |
| ![Grey, crossed out in red](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/main/sources/CloudMediaBackup/images/cloud-excluded.png) | Blocked by an exclusion, or by your "Never back up" choice |

You can put them on the image, below the card with the other small icons, or hide them.

![Scene cards with the clouds of the plugin](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/refs/heads/main/sources/CloudMediaBackup/images/cards.png)

### The cloud in the top bar

At the top right of Stash, a cloud opens the plugin page. The number on it is how many scenes and galleries are waiting for upload, including those whose last upload failed. It stops at "999+": hover over it to see the exact number.

![The cloud of the plugin in the top bar](https://raw.githubusercontent.com/Pouki-dlb/stash-plugins/refs/heads/main/sources/CloudMediaBackup/images/ico.png)

This number updates as you browse Stash, without running a task. When there is nothing to upload, the cloud stays, but without a number.

## The choices I made

**A file you delete at home stays on Mega.** It doesn't matter whether a disk died or you deleted the file from Stash, from your disk or from both, by mistake or on purpose. These copies are listed as "Orphans" on the plugin page, and you decide whether to delete them.

**What no longer matches your rules, on the other hand, is removed from Mega.** By default, the files go to the Mega rubbish bin.

**No mass removal without your confirmation.** If a sync wants to remove more than 20 files, or more than 10% of the backup (from 5 files up), it removes nothing until you confirm. Both limits can be changed. If a disk is unplugged, its files stay on Mega.

**The plugin only touches its own files.** It never changes or deletes your local files, or anything you put on Mega yourself.

**Your files stay readable without the plugin.** On Mega, you find the same folders and the same names as at home. You can get everything back from the Mega website or with rclone, even without Stash.

**No restore button.** Recovering a whole library is rare and delicate, and rclone does it well.

**Nothing runs on its own.** There is no scheduled sync: Stash has no scheduler, and I haven't found a solution that is simple and reliable enough on every system.

**Mega only.** For a backup, I prefer one service that has been checked to twenty that "should work". I'll add the others one at a time, depending on demand.

## Known limitations

- If an upload is interrupted, the current file starts over from zero. Finished files are kept.
- On Mega, the plugin compares file sizes, not contents.
- The Mega rubbish bin may count towards your quota. Empty it if needed.
- The `cloud-media-backup` folder, next to the Stash configuration, holds your rules and the list of what was uploaded. Back it up along with the Stash database.
- Restoring a whole library has only been checked by an automated test, on a few small files. Nobody has done it at full scale from Mega yet.
- Don't make it your only backup while it is in beta.

## Feedback

What I'd most like to know:

1. Does the installation go smoothly on Docker, macOS and Windows? If not, at which step does it get stuck?
2. Which cloud service do you use? I'll add the most requested ones, one at a time.

If something goes wrong, run **Diagnostic** at the top of the page, and send me its result, your system and your Stash version. Read the logs before posting them: they contain your file names.

Source code: https://github.com/Pouki-dlb/stash-plugins/tree/main/sources/CloudMediaBackup
