# pi-tmux-scrollback

Use tmux copy mode on [pi](https://github.com/earendil-works/pi)'s fullscreen transcript. Press `prefix-[` in a pi pane and you get the whole conversation in normal tmux copy mode: scroll, search with `/` and `?`, jump with `n` and `N`, select and yank with your own copy-mode bindings, and press `q` to return to pi.

## The problem

If you run pi inside tmux, you have to pick one of two broken setups.

**Regular mode: the screen flickers on every resize.** In regular mode (`"tuiMode": "regular"`), pi prints its transcript into the terminal's normal scrollback. When the pane's width or height changes, pi clears tmux's scrollback and prints the whole transcript again. A resize happens more often than you'd think:

- zooming a pane with `prefix-z`, or unzooming it
- closing the pane next to pi, or opening a new one
- switching to a layout or client with a different size
- opening pi in a `display-popup`

Each time, you watch the entire conversation scroll past from top to bottom, and the longer the session, the longer it takes. Pi users have reported this upstream ([#1231](https://github.com/earendil-works/pi/issues/1231), [#6050](https://github.com/earendil-works/pi/issues/6050), [#9255](https://github.com/earendil-works/pi/issues/9255)). A fix ([#12275](https://github.com/earendil-works/pi/pull/12275)) was closed without being merged. No tmux setting helps, because the pane really does change size.

**Fullscreen mode: `prefix-[` stops working.** Fullscreen mode, pi's default, fixes the flicker. Pi draws on the terminal's alternate screen, the same way vim and less do, and on a resize it repaints only the visible rows. But the alternate screen has no scrollback. In a fullscreen pi pane, tmux's `prefix-[` opens copy mode over the visible rows and nothing else. You can no longer scroll back to an earlier answer, search for an error message from ten minutes ago, or yank a command the agent ran.

Pi has its own scroll keys in fullscreen mode (`PageUp`, `PageDown`, `ctrl+shift+f` to search). They work, but they are not tmux copy mode: no vi motions, no `/` and `?` with your tmux search settings, and no yank into your clipboard pipe.

**The fix: fullscreen mode, plus copy mode over the full transcript.** With this extension, you keep fullscreen mode, so a resize repaints one screen instead of the whole transcript. And `prefix-[` opens tmux copy mode over the entire conversation, with the same keys you use in every other pane.

![Copy mode over pi's fullscreen transcript: search highlights and the match counter](demo.gif)

## Install

```bash
pi install npm:pi-tmux-scrollback
```

Then add this line to `~/.tmux.conf` and reload it with `tmux source-file ~/.tmux.conf`:

```tmux
bind-key [ if-shell -F '#{&&:#{@pi_scrollback},#{m/r:^(node|bun|pi)$,#{pane_current_command}}}' 'send-keys -H 1b 5b 33 34 7e' 'copy-mode'
```

In every pane that isn't running pi with this extension, the binding runs plain `copy-mode`, so `prefix-[` works as before. If pi starts in fullscreen mode and the binding is missing, the extension shows the line to add.

### Optional: tmux settings that make search nicer

These are ordinary tmux settings, not part of the extension. They apply to copy mode in every pane.

```tmux
setw -g mode-keys vi
# p for the previous match, next to n
bind-key -T copy-mode-vi p send-keys -X search-reverse
# Every match in one color, the current match in another
set -g copy-mode-match-style 'fg=black,bg=yellow'
set -g copy-mode-current-match-style 'fg=black,bg=colour208'
# Copy the selection to the macOS clipboard
bind-key -T copy-mode-vi y send-keys -X copy-pipe-and-cancel "pbcopy"
```

## Usage

| Key | Action (vi mode-keys) |
| --- | --- |
| `prefix-[` | Open copy mode over the whole transcript |
| `/` and `?` | Search down and up |
| `n` and `N` | Next and previous match, in the direction of the last search |
| `g` and `G` | Top and bottom of the transcript |
| `v`, then `y` | Select, then copy |
| `q` | Return to pi |

## How it works

1. `prefix-[` in a pi pane sends F20 to pi instead of entering copy mode. No keyboard has an F20 key, so it never collides with a real keypress. The binding checks a pane option that the extension sets (`@pi_scrollback`) and that the pane still runs pi, so a pi that crashed without cleaning up never sends F20 to your shell.
2. The extension catches F20 and renders the full transcript, with its colors, at the pi pane's width.
3. It prints that output into a pane in a hidden tmux session (`_pi-scrollback`), sized to match the pi pane so lines wrap the same way.
4. It runs `tmux copy-mode -s <hidden pane> -t <pi pane>`. Since tmux 3.2, copy mode can show another pane's content, so copy mode opens right where pi is, over the full history.

In regular mode, pi's output is already in tmux's scrollback, so the extension opens plain copy mode.

## Requirements

- tmux 3.2 or later (for `copy-mode -s`).
- pi in fullscreen mode, the default. The setting is `"tuiMode": "fullscreen"` in `~/.pi/agent/settings.json`.

## Limitations

- **Snapshot.** Copy mode shows the transcript as it was when you pressed `prefix-[`. Output that arrives later appears the next time you press it.
- **Copy mode shows what pi shows.** Tool output that pi has collapsed (`... (11 earlier lines, ctrl+o to expand)`) stays collapsed. Press `ctrl+o` in pi first to expand it, then `prefix-[`.
- **Images are blank lines.** Inline images are not text, so tmux can't scroll them.
- **Uses a private pi-tui method.** The full transcript comes from `getPrimaryScrollView`, which is not public API. If a pi update removes it, the extension warns once and falls back to copy mode over the visible screen. The test suite checks the method against the installed pi, so a breaking update shows up as a failing test.
- **One hidden session.** `_pi-scrollback` appears in `prefix-s`. It holds one idle window, plus one window per pi pane that has used copy mode. A pane's window is removed when its pi exits.

## Alternatives

- **Pi's built-in keys.** `PageUp`/`PageDown`, `ctrl+shift+f` (search), `ctrl+up`/`ctrl+down` (previous and next prompt), `ctrl+home`/`ctrl+end`. More can be bound in `keybindings.json`.
- **[pi-copy-mode](https://www.npmjs.com/package/pi-copy-mode).** A vim-style copy mode built inside pi, with annotations and reactions. Use it if you want copy mode outside tmux.
- **Regular mode** (`"tuiMode": "regular"`). Keeps tmux scrollback, but pi reprints the whole transcript on every resize.

## Development

```bash
npm install
npm test          # unit tests; the tmux tests run only inside tmux
npm run typecheck
pi -e ./index.ts  # try it without installing
```

## License

MIT
