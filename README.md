# pi-tmux-scrollback

Keyboard copy mode for [pi](https://github.com/earendil-works/pi)'s fullscreen transcript in tmux. Press `prefix-[` in a pi pane, the same key as tmux copy mode, and move through the whole conversation with vi keys: search with `/` and `?`, jump between matches with `n` and `p`, select with `v` or `V`, and yank with `y` into your clipboard and the tmux paste buffer. Press `q` to return to pi.

Copy mode runs inside pi and drives pi's own selection, search and clipboard. It opens in about a millisecond and keeps no second copy of the transcript.

## The problem

If you run pi inside tmux, you have to pick one of two broken setups.

**Regular mode: the screen flickers on every resize.** In regular mode (`"tuiMode": "regular"`), pi prints its transcript into the terminal's normal scrollback. When the pane's width or height changes, pi clears tmux's scrollback and prints the whole transcript again. A resize happens more often than you'd think:

- zooming a pane with `prefix-z`, or unzooming it
- closing the pane next to pi, or opening a new one
- switching to a layout or client with a different size
- opening pi in a `display-popup`

Each time, you watch the entire conversation scroll past from top to bottom, and the longer the session, the longer it takes. Pi users have reported this upstream ([#1231](https://github.com/earendil-works/pi/issues/1231), [#6050](https://github.com/earendil-works/pi/issues/6050), [#9255](https://github.com/earendil-works/pi/issues/9255)). A fix ([#12275](https://github.com/earendil-works/pi/pull/12275)) was closed without being merged. No tmux setting helps, because the pane really does change size.

**Fullscreen mode: `prefix-[` stops working.** Fullscreen mode, pi's default, fixes the flicker. Pi draws on the terminal's alternate screen, the same way vim and less do, and on a resize it repaints only the visible rows. But the alternate screen has no scrollback. In a fullscreen pi pane, tmux's `prefix-[` opens copy mode over the visible rows and nothing else. You can no longer scroll back to an earlier answer, search for an error message from ten minutes ago, or yank a command the agent ran with the keyboard.

Pi has its own tools in fullscreen mode: scroll keys (`PageUp`, `PageDown`), search (`ctrl+shift+f`), and copy-on-select with the mouse. They work, but there is no way to select and copy with the keyboard, and `prefix-[`, the key your hands already know, does nothing useful.

**The fix: fullscreen mode, plus keyboard copy mode over the full transcript.** With this extension, you keep fullscreen mode, so a resize repaints one screen instead of the whole transcript. And `prefix-[` opens a vi copy mode over the entire conversation, with the keys you use in every other pane.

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

## Usage

| Key | Action |
| --- | --- |
| `prefix-[` | Enter copy mode, with the cursor on the last visible row. Press it again to leave |
| `h` `j` `k` `l`, arrows | Move by cell and row. A number repeats the move: `5k` |
| `w` `b` `e`, `W` `B` `E` | Next word, previous word, end of word |
| `0` `^` `$` | Start of the row, first non-blank, end of the row |
| `ctrl+u` `ctrl+d`, `ctrl+b` `ctrl+f` | Half a page and a full page, up and down |
| `g` `G` | Top and bottom of the transcript |
| `H` `M` `L` | Top, middle and bottom of the screen |
| `/` and `?` | Search down and up. Enter runs the search; an empty search repeats the last one |
| `n`, and `N` or `p` | Next match, and previous match, in the direction of the last search |
| `v` or `space`, `V` | Start a character selection, or a line selection |
| `y` or `Enter` | Copy the selection to the clipboard and the tmux paste buffer, then leave |
| `q`, `Escape` or `ctrl+c` | Leave without copying. In the search prompt, `Escape` cancels the search only |

Pi's footer shows `COPY MODE`, the cursor row, and the last search with its match count, such as `ECONNREFUSED 3 of 75`. Every match is highlighted, and the current one stands out. The mouse keeps working while copy mode is open.

## How it works

1. `prefix-[` in a pi pane sends F20 to pi instead of entering tmux copy mode. No keyboard has an F20 key, so it never collides with a real keypress. The binding checks a pane option that the extension sets (`@pi_scrollback`) and that the pane still runs pi, so a pi that crashed without cleaning up never sends F20 to your shell.
2. The extension catches F20 and starts copy mode inside pi. From then on it handles every key itself, so nothing reaches pi's editor.
3. Each key moves a cursor over the rows of pi's transcript view. The extension draws the cursor and the selection with pi's own selection highlight, scrolls pi's view to keep the cursor visible, runs `/` and `?` through pi's transcript search, and copies with pi's clipboard code (the native clipboard, or OSC 52). It also runs `tmux set-buffer`, so `prefix-]` pastes what you yanked.
4. On exit it clears the selection and closes the search. If pi was following new output when you started, it scrolls back to the end.

In regular mode, pi's output is already in tmux's scrollback, so the binding opens plain tmux copy mode.

### Fallback

Pi's selection and search are private in pi-tui. If a pi update renames or reshapes a member the extension uses, the extension warns once and falls back to the method from v0.1: it prints the transcript into a pane in a short-lived hidden tmux session (`_pi-scrollback-<pid>-<n>`), opens tmux copy mode over that pane with `copy-mode -s`, and kills the session as soon as copy mode has taken the history. The test suite runs the extension against the pi installed on the machine as well as the dev dependency, so a breaking pi update shows up as a failing test.

## Requirements

- tmux. The fallback needs tmux 3.2 or later, for `copy-mode -s`.
- pi in fullscreen mode, the default. The setting is `"tuiMode": "fullscreen"` in `~/.pi/agent/settings.json`.

## Limitations

- **Vi keys only.** Copy mode follows tmux's `copy-mode-vi` table. The emacs table, rectangle selection, `f` and `t` jumps, and marks are not implemented.
- **Copy mode shows what pi shows.** Tool output that pi has collapsed (`... (11 earlier lines, ctrl+o to expand)`) stays collapsed. Press `ctrl+o` in pi first to expand it, then `prefix-[`.
- **Rows are display rows.** A long line that pi wraps over three rows is three rows for `j` and `k`, the same as tmux copy mode over wrapped output.
- **Uses private pi-tui members.** See [Fallback](#fallback).

## Alternatives

- **Pi's built-in keys.** `PageUp`/`PageDown`, `ctrl+shift+f` (search), `ctrl+up`/`ctrl+down` (previous and next prompt), `ctrl+home`/`ctrl+end`, and copy-on-select with the mouse. More can be bound in `keybindings.json`.
- **[pi-copy-mode](https://www.npmjs.com/package/pi-copy-mode).** A larger vim-style copy mode inside pi, with annotations and reactions, opened from inside pi instead of with `prefix-[`. Use it if you want copy mode outside tmux.
- **Regular mode** (`"tuiMode": "regular"`). Keeps tmux scrollback, but pi reprints the whole transcript on every resize.

## Development

```bash
npm install
npm test          # unit and contract tests; the tmux tests run only inside tmux
npm run typecheck
pi -e ./index.ts  # try it without installing
```

## License

MIT
