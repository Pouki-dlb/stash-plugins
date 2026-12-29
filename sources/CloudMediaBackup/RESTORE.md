# Cloud Media Backup: restore and troubleshooting

What the plugin does and how to install it is in the [README](https://github.com/Pouki-dlb/stash-plugins/blob/main/sources/CloudMediaBackup/README.md).

## Back up the plugin's own data

The `cloud-media-backup` folder, next to the Stash configuration file, holds your rules, your individual choices and the list of what was uploaded. The plugin does not send it to Mega. **Back it up along with the Stash configuration and database**, wherever you keep those, while no sync is running.

Without it, nothing is lost on Mega and nothing is uploaded twice, but the plugin no longer knows which files are its own: it stops replacing and removing the copies already there.

## Restore everything

For when the whole library is lost. There is no restore button, rclone does it with one command per library.

> **Do not run Clean in Stash before the restore is finished.** Stash would forget the missing items, with their ratings, tags and markers.

Keep these away from home: a copy of the Stash configuration and database, the `cloud-media-backup` folder, your Mega password and your Mega recovery key.

1. If Stash is lost too, reinstall it and put back its configuration, its database and the `cloud-media-backup` folder. Reinstall rclone and recreate the `mega` connection with `rclone config`.
2. Mount the new storage at the same path as before, so that Stash finds its files again. Check that it is really mounted, otherwise the files would fill the system disk:

   ```
   df -h "/path/to/library"
   ```

3. Do not start a sync during the restore. List the backed up libraries:

   ```
   rclone lsd mega:Stash
   ```

4. For each one, as the user running Stash, see what would be downloaded:

   ```
   rclone copy "mega:Stash/LibraryName" "/path/to/library" --ignore-existing --dry-run
   ```

   `LibraryName` is normally the last folder of the library path. Then download for real. This keeps running after you close the terminal:

   ```
   nohup rclone copy "mega:Stash/LibraryName" "/path/to/library" --ignore-existing --stats 1m --stats-log-level NOTICE --log-file ~/restore.log > /dev/null 2>&1 &
   ```

   Follow it with `tail -f ~/restore.log`. If it stops, run the same command again: finished files are skipped.

5. Check that everything arrived. It must report 0 differences:

   ```
   rclone check "mega:Stash/LibraryName" "/path/to/library" --one-way --size-only
   ```

6. In Stash, run a Scan, then a Dry run in Cloud Media Backup: it should have nothing to upload.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| Windows: exit status 9009 | Stash found the Python placeholder of Windows. Install Python, then set Python executable path in Settings > System |
| Diagnostic fails on Destination | Run `rclone about mega:` as the user running Stash. If it fails there too, fix it with `rclone config` |
| "is not a Mega connection" | Create an rclone connection of type `mega`, then write its name in rclone remote, in the settings |
| Library empty or unreachable | A disk is probably unplugged. Nothing is removed in the meantime |
| Not enough free space | Narrow your rules, or empty the Mega rubbish bin, which may count towards your quota |
| No badges | Reload the page. If they are still missing, check that Stash can write to the plugin folder |
| A sync was interrupted | Run it again. Finished files are kept, the interrupted one starts over |

rclone's own messages are in `cloud-media-backup/rclone.log`.
