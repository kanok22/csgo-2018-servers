# Family addon Lua API (resolver scripting)

The addon embeds Lua 5.4 (`third_party/lua`). Each script runs in its own Lua state. Scripts get these libraries: base, string, table, math, utf8 and coroutine. They do not get `io`, `os`, `package`, `debug`, `dofile` or `loadfile`.

Scripts live in `Documents\family_addon\scripts\*.lua`. `lua_api::initialize()` creates this folder.

## C++ side (`lua_api.hpp`)

| function | what it does |
|---|---|
| `bool lua_api::initialize()` | Creates the scripts folder and installs the resolver hooks in family.dll. Safe to call again. Returns true when the hooks are active. |
| `void lua_api::shutdown()` | Removes only the lua hooks (never `MH_Uninitialize`) and unloads every script. |
| `bool lua_api::hooks_installed()` | Hook state. |
| `std::string lua_api::scripts_dir()` | Absolute folder path, ending in `\`. |
| `std::vector<std::string> lua_api::list_scripts()` | The `*.lua` file names in the folder. |
| `std::vector<std::string> lua_api::loaded_scripts()` | The scripts that are running. |
| `bool lua_api::is_loaded(name)` | Whether a script is loaded. |
| `bool lua_api::load(name)` | Loads or reloads `name` (`.lua` is optional). Also tries to install the hooks if family.dll was not loaded at `initialize`. |
| `bool lua_api::unload(name)` | Calls `resolver.on_unload()` if it exists, then closes the state. |
| `bool lua_api::reload(name)` | Unload, then load. |
| `void lua_api::unload_all()` | Unloads every script. |
| `std::string lua_api::last_error()` | The last load error or callback error. |
| `void lua_api::before_frame()` | 1.3. Render thread, called by `astral::menu::BeforeFrame` before `ImGui::NewFrame`. Builds queued `render.load_font` requests into the atlas and releases dropped script textures. |
| `void lua_api::game_event(void* evt)` | 1.1. Called by `events.cpp` with an `IGameEvent*` (game thread). Forwards events to scripts, pairs hits with shots, resets per-player state on server_spawn / player_disconnect. |

All of these are thread safe (one recursive mutex around every Lua state).

Errors are printed to the game console in red as `[lua] ...`, with a traceback. They are never thrown. A script that errors keeps running: each callback is pcall'd, and repeated errors are rate limited to the first 20, then every 500th. The hooks and memory reads are protected with SEH.

## Resolver callbacks

Define these functions in the global `resolver` table. Every one is optional.

| callback | when |
|---|---|
| `resolver.pre_stand(ctx)` | Before family's ResolveStand (on ground, not moving). |
| `resolver.on_stand(ctx)` | After ResolveStand. |
| `resolver.pre_walk(ctx)` | Before ResolveWalk (on ground, anim velocity² > 0.01). |
| `resolver.on_walk(ctx)` | After ResolveWalk. |
| `resolver.pre_air(ctx)` | Before ResolveAir (not on ground). |
| `resolver.on_air(ctx)` | After ResolveAir. |
| `resolver.on_unload()` | When the script is unloaded. |

When more than one script is loaded, they run in load order. The last `set_yaw` wins.

### ctx

A `ctx` is only valid inside its callback. If a script keeps it and uses it later, the access raises an error.

**Read fields**

| field | type | source |
|---|---|---|
| `index` | int | entity index |
| `kind` | string | `"stand"`, `"walk"` or `"air"` |
| `phase` | string | `"pre"` or `"post"` |
| `entity` | int | C_CSPlayer pointer |
| `record` / `data` | int | raw record pointer / raw per-player data pointer |
| `has_prev` | bool | a previous record exists |
| `eye_yaw`, `final_yaw` | number | rec+0x64, the resolved yaw (both names are the same field) |
| `eye_pitch` | number | rec+0x60 |
| `net_eye_yaw` | number | rec+0x70, the networked eye yaw |
| `lby` | number | rec+0x84 |
| `velocity` | {x,y,z} | rec+0x3C |
| `anim_velocity` | {x,y,z} | rec+0x3F0, the velocity the resolver's speed test uses |
| `speed` | number | 2D length of `anim_velocity` |
| `origin` | {x,y,z} | rec+0x30 |
| `flags`, `on_ground` | int, bool | rec+0x2C |
| `lag` | int | rec+0x0C, choked ticks |
| `sim_time` | number | rec+0x24 |
| `anim_time` | number | rec+0x430 |
| `mode` | int | rec+0x420, the resolve mode: 0 = networked eye, walk = 1, stand = 2..7, air = 9..13 |
| `state` | int | rec+0x424 (stand sets 1) |
| `sub_mode` | int | rec+0x42C (0 or 7) |
| `layers` | table [0..12] | all anim layers (see `ctx:layer`) |
| `stand_index`, `misses` | int | data+0x3F4. Stand step counter, `++` in ResolveStand. **Not verified as a miss counter.** |
| `stand_index_prev` | int | data+0x3F8 |
| `lby_timer` | number | data+0x3C8, next lby update time |
| `records` | int | data+0x18, the size of the record deque |
| `override` | number/nil | the pending `set_yaw` value |
| `prev_lby`, `prev_eye_yaw`, `prev_anim_time`, `prev_mode` | number/nil | from the previous record |
| `offsets` | table | the same table as `api.offsets()` |

**Writable fields**

| field | notes |
|---|---|
| `eye_yaw` / `final_yaw` | Same as `ctx:set_yaw(v)`. |
| `eye_pitch` | Written straight to the record. |
| `lby` | Written straight to the record. |
| `mode`, `state`, `sub_mode` | Written straight to the record. |

**Methods**

| method | |
|---|---|
| `ctx:set_yaw(v)` | Overrides the resolved yaw (normalized to ±180). In the `pre_` phase it is stored and applied after family's function runs. In `on_` it is written at once. It is written when the sub resolver returns, before family reads rec+0x64 in PostResolve. |
| `ctx:layer(i)` | Returns `{order, sequence, prev_cycle, weight, weight_delta_rate, playback_rate, cycle}` for layer `i` (0..12). |
| `ctx:pose(i)` | Pose parameter `i` (0..23), raw 0..1. |
| `ctx:read_float(off [, base])` / `ctx:read_int(off [, base])` | Raw read. `base` is `"record"` (default), `"prev"` or `"data"`. `off` must be 0..0x2000. Returns nil if the read faults. |
| `ctx:write_float(off, v [, base])` / `ctx:write_int(off, v [, base])` | Raw write. Returns success. |

## Globals

| name | |
|---|---|
| `client.log(...)` and `print(...)` | Console line `[lua] script: ...`. Arguments are converted with tostring and joined with spaces. |
| `client.error(...)` | The same line, in red. |
| `globals.curtime`, `realtime`, `frametime`, `tickcount`, `framecount`, `interval_per_tick`, `max_clients` | Live values from CGlobalVarsBase. |
| `entity.get_prop(idx, prop [, table = "DT_CSPlayer"] [, element = 0])` | Netvar read. The result type comes from the RecvProp: float gives a number, vector gives 3 numbers, vectorxy gives 2, string gives a string. `m_b*` names give a bool. Anything else gives an int. Returns nil if the entity or prop is not found. |
| `entity.get_prop_offset(prop [, table])` | The netvar offset, or 0. |
| `entity.get_local_player()` | The local player's index. |
| `entity.is_valid(idx)` | Whether the entity exists. |
| `api.offsets()` | `{ record = {...}, data = {...}, layer = {...}, functions = {...} }`. Every value is a number offset or RVA. |
| `api.family_base()` | family.dll module base, or 0. |
| `api.version` | `"1.6"` (see "1.1 additions" .. "1.6 additions" at the end) |

## Offsets

### LagRecord (family.dll, size 0x458)

| name | offset | type |
|---|---|---|
| lag | 0x0C | int |
| dormant | 0x10 | bool |
| sim_time | 0x24 | float |
| flags | 0x2C | int |
| origin | 0x30 | vector |
| velocity | 0x3C | vector |
| eye_pitch | 0x60 | float |
| eye_yaw | 0x64 | float (resolved yaw) |
| net_eye_yaw | 0x70 | float |
| lby | 0x84 | float |
| layers | 0xB8 | 13 × 0x38 |
| poses | 0x390 | 24 floats |
| anim_velocity | 0x3F0 | vector |
| mode | 0x420 | int |
| state | 0x424 | int |
| sub_mode | 0x42C | int |
| anim_time | 0x430 | float |

### Per-player resolver data (AimPlayer)

| name | offset |
|---|---|
| entity | 0x00 |
| records deque | 0x0C (map), 0x10 (map size), 0x14 (offset), 0x18 (size) |
| lby_timer | 0x3C8 |
| stand_index | 0x3F4 |
| stand_index_prev | 0x3F8 |

### AnimationLayer

order 0x14, sequence 0x18, prev_cycle 0x1C, weight 0x20, weight_delta_rate 0x24, playback_rate 0x28, cycle 0x2C.

### Hooked functions (family.dll, IDA base 0x10000000)

| name | address | convention |
|---|---|---|
| Resolver::ResolveAngles | 0x1007F60A | thiscall(resolver, data, rec), retn 8. Not hooked by the lua API (free: the addon no longer hooks it). |
| Resolver::ResolveStand | 0x10080C7D | thiscall(resolver, data, rec, prev, +5 args), retn 0x20 |
| Resolver::ResolveWalk | 0x10082224 | thiscall(resolver, data, rec, prev, byte, float), retn 0x14 |
| Resolver::ResolveAir | 0x1007F186 | thiscall(resolver, data, rec, prev, byte), retn 0x10 |
| Shots::OnShotFire | 0x1006FFAA | thiscall(shots = 0x101C1DA8, target AimPlayer*, LagRecord*, record copy, point*, std::string* label, a8, byte, a10, byte, byte), retn 0x28. Prologue `53 8B DC 51 51 83 E4 F8`. 1.1. |
| Aimbot AddRecordSlot ( sub_10011A74 ) | 0x10011A74 | thiscall(aimbot, target, LagRecord*), retn 8. MinHook, installed on the first `ctx:skip` ( 1.6 ). Prologue `55 8B EC 83 EC 58 56 8B 75 0C` checked. Naked entry saves BuildRecordList's ebp for the lerp sources. |
| AimPlayer::UpdateAnimations call site | 0x100242C9 | not a MinHook: the 6 byte `FF 15 <0x101C62B8>` (call [game animstate update]) is replaced by `E8 rel32 90`. Checked bytes at 0x100242C7: `8B 0F FF 15` + the pointer address. 1.1. |
| SetAbsAngles wrapper (called, not hooked) | 0x1000F0D5 | thiscall(ent, const QAngle*). Checked bytes `55 8B EC C5 FA 10 05 ?? ?? ?? ?? C5 FA 11 81 C4 00 00 00`. 1.1. |
| notify / logger (observed) | 0x1001A4AC | hooked by `astral/addon/overlays.cpp`; lua_api reads the lines through `addon::overlays::notify_observer_ex` and keeps only those whose return address is inside Shots::ResolveMissReason 0x1006E098..0x1006FFAA. 1.1. |

Since 1.1 every hook is checked and installed on its own (own expected bytes per hook). A mismatch skips only that hook and logs `hook <name> ( family.dll+0x... ): prologue mismatch, skipped`. Each installed hook logs one `installed` line. `api.hooks()` returns the state.

## Example

See `examples/simple_resolver.lua`:

```lua
function resolver.on_stand(ctx)
    if ctx.mode == 0 then return end          -- family kept the networked eye
    ctx:set_yaw(ctx.lby + 58)
end

function resolver.on_walk(ctx)
    if ctx.speed > 30 then ctx:set_yaw(ctx.lby) end
end
```

---

## Menu, drawing and input

Scripts can add their own options to the **Scripting** page (right column, under the script's name) and draw on screen.
Values save on their own to `<script>.cfg` next to the script and come back on the next load.
See `examples/menu_demo.lua`.

### Callbacks

| Call | When it runs |
|---|---|
| `client.set_event_callback("paint", fn)` | every frame; `render.*` only works in here |
| `client.set_event_callback("menu", fn)` | every frame while the menu is open |
| `client.set_event_callback("unload", fn)` | when the script is unloaded |
| `client.set_event_callback("setup_command", fn)` | 1.6: every command, after family's CreateMove, `fn(cmd)`; see "1.6 additions" |

Make callbacks and `ui.*` elements while the script loads (top level of the file).

### ui

Every `ui.*` call returns an element with `:get()`, `:set(value)` and `:visible(bool)`. The last argument of each can be a function, called when the value changes (or the button is pressed).

| Function | `:get()` returns |
|---|---|
| `ui.checkbox(name, default [, fn])` | `bool` |
| `ui.slider(name, min, max [, default, format, fn])` | number (whole numbers if min, max and default are integers) |
| `ui.combo(name, { items }, [default_index, fn])` | `item_name, index` (index from 1) |
| `ui.multi(name, { items } [, fn])` | table `{ [item_name] = bool }` |
| `ui.color(name, r, g, b, a [, fn])` | `r, g, b, a` (0-255) |
| `ui.input(name, default_text [, fn])` | `string` |
| `ui.keybind(name, "hold" / "toggle" / "always" [, vk, fn])` | `active, vk` |
| `ui.button(name, fn)` | — |
| `ui.label(text)` | — |
| `ui.is_menu_open()` | `bool` |

`:set` takes the same shape `:get` returns (combo takes the item name or its index; multi takes the table; color takes `r, g, b, a`).

### render (inside `paint` only)

| Function | |
|---|---|
| `render.text(x, y, r, g, b, a, text [, centered])` | text with a 1px shadow |
| `render.measure_text(text)` | `w, h` |
| `render.rect(x, y, w, h, r, g, b, a [, rounding])` | outline |
| `render.rect_filled(x, y, w, h, r, g, b, a [, rounding])` | filled |
| `render.gradient(x, y, w, h, r1, g1, b1, a1, r2, g2, b2, a2 [, horizontal])` | two-colour fill |
| `render.line(x1, y1, x2, y2, r, g, b, a [, thickness])` | |
| `render.circle(x, y, radius, r, g, b, a [, thickness])` | outline |
| `render.circle_filled(x, y, radius, r, g, b, a)` | |
| `render.triangle(x1, y1, x2, y2, x3, y3, r, g, b, a)` | filled |
| `render.screen_size()` | `w, h` |

### input and client

| Function | |
|---|---|
| `input.key_down(vk)` | `bool`, a Windows virtual key code (0x41 = A) |
| `input.mouse_pos()` | `x, y` |
| `client.notify(text)` | one line in the on-screen notifications |
| `client.log(text)` / `print(...)` | console |

---

## Adding to the main menu ( menu.tab )

Scripts can put their own sub tabs and sections into the real FH menu. They're drawn with the same
widgets family's options use, so they look native.

```lua
local tab = menu.tab("rage", "my tab")     -- page: "rage" / "visuals" / "movement" / "skins"
local left  = tab:group("aimbot", 1)        -- 1 = left column, 2 = right column
local right = tab:group("accuracy", 2)

local enable = left:checkbox("enable", false)
local hc     = right:slider("hitchance", 1, 100, 60, "%.0f%%")
local mode   = right:combo("mode", { "normal", "high" }, "high")
local flags  = right:multi("flags", { "a", "b", "c" }, { "a", "c" })   -- defaults by name or 1-based index
local col    = left:color("", 255, 255, 255, 200)                     -- empty label right after a checkbox = swatch on its row
local key    = right:keybind("override", "toggle")                    -- right click the key row to switch hold / toggle / always
```

- A tab name family already uses on that page ( e.g. `menu.tab("rage", "aimbot")` ) gives you family's
  tab; your groups go under family's own options.
- Groups take the same elements as `ui.*`: `checkbox slider combo multi color keybind button label input`
  ( call them with `:` ).
- `el:visible(function() return enable:get() end)` hides an element until the function returns true
  ( checked every frame the menu draws ). `el:callback(fn)` runs when the value changes.
- Repeated labels are fine ( per-weapon copies, empty labels ); each copy saves on its own.
- Scripts ticked on the Scripting page are written to `autoload.txt` and load again on the next
  injection, so their tabs come back by themselves.



---

## Family's own options ( family.* )

Every option of family's menu, so a script can put them wherever it wants or draw its own menu.

| call | what it does |
|---|---|
| `family.tabs()` | `{ "aimbot", "anti-aim", ... }` in family's order |
| `family.options()` | every option: `{ key, id, label, tab, type, column, shown, inline, items, min, max, step, decimals, suffix, alpha }` |
| `family.get(key)` | checkbox `bool`, slider `number`, combo `index ( 1 based ), name`, multi `{ bool, ... }`, color `r, g, b, a`, keybind `vk` ( 0 = none ), input `text` |
| `family.set(key, ...)` | same forms as get; changes family for real. A combo takes the 1 based index **or the item name** ( case-insensitive, 1.6 ), e.g. `family.set("anti-aim/lag_mode3", "max")`. Returns `false` when the key or the name is unknown ( the option is left alone ). |
| `family.press(key)` | presses a family button ( load / save config ... ) |
| `family.shown(key)` | family's own "only show when ..." rule for that option right now |

`key` is `"<tab>/<file id>"` ( or `"<tab>#<n>"` when the option has no id ). `type` is one of
`checkbox slider combo multi color keybind input button`. `inline = true` means a label-less colour / key that
family draws on the row before it.

## Your own menu ( menu.takeover )

`menu.takeover(true)` hides the FH window; your `"menu"` callback then draws the menu instead ( the menu key,
the cursor and blocking the game's mouse stay the same ). `menu.takeover(false)` or unloading gives it back.
`menu.set_open(bool)` opens / closes the menu.

Drawing in the `"menu"` callback goes on top of everything.

- `render.text(x, y, r, g, b, a, text [, flags [, font ] ])`: flags `"c"` centered, `"r"` right, `"n"` no shadow;
  font `"tahoma"` ( 12 px, supremacy look ), `"verdana"`, `"default"`
- `render.measure_text(text [, font ])`, `render.push_clip(x, y, w, h)`, `render.pop_clip()`
- `input.mouse_down(b)`, `input.mouse_clicked(b)`, `input.mouse_released(b)` ( 1 left, 2 right, 3 middle ),
  `input.mouse_wheel()`, `input.key_pressed(vk)` ( went down this frame ), `input.typed()` ( characters typed this
  frame ), `input.block_keys(bool)` ( while your text box has focus, keys stop reaching the game )
- `client.time()`, `client.frametime()`, `client.date()`; `print(...)` goes to the console

## Drawing with the game's renderer ( surface.* )

`render.*` draws with imgui. `surface.*` draws with the game's own vgui surface, the renderer supremacy, rax and most
source cheats use: real windows fonts with the engine's drop shadow / outline, `DrawFilledRectFade`, textures and svg
icons. Use whichever look you want; a whole menu can be built on either.

Call `surface.*` drawing from the `"paint"` / `"menu"` callbacks ( outside them it does nothing ). It is drawn on the game's
FocusOverlayPanel, under anything drawn with `render.*`.

| call | what it does |
|---|---|
| `surface.create_font(name, tall [, weight [, flags ] ])` | font handle. `flags`: a number ( FONTFLAG_* ) or words `"dropshadow outline antialias additive italic underline blur"` |
| `surface.add_font_file(path)` | loads a `.ttf` / `.otf` ( relative paths are from the scripts folder ), then use its family name in `create_font` |
| `surface.text(font, x, y, r, g, b, a, text [, align ])` | align `"l"` / `"c"` / `"r"` |
| `surface.text_size(font, text)` | `w, h` |
| `surface.rect(x, y, w, h, r, g, b, a)` / `surface.rect_filled(...)` | outline / filled |
| `surface.fade(x, y, w, h, r, g, b, alpha_from, alpha_to [, horizontal ])` | `DrawFilledRectFade` |
| `surface.line(x0, y0, x1, y1, r, g, b, a)`, `surface.circle(x, y, radius, segments, r, g, b, a)` | |
| `surface.texture_svg(svg_text, w, h)` | texture of an svg ( white with its shading, tint it when drawing ) |
| `surface.texture_rgba(w, h, bytes [, linear ])` | texture from raw rgba bytes |
| `surface.texture(tex, x, y, w, h [, r, g, b, a ])` | draws a texture tinted |
| `surface.polygon({ x1, y1, ... }, r, g, b, a [, tex, { u1, v1, ... } ])` | filled convex polygon, textured with uvs ( rotated icons ) |
| `surface.push_clip(x, y, w, h)` / `surface.pop_clip()` | nested clips intersect |
| `surface.screen_size()` | |

`examples\rax_menu.lua` is a full example on `surface.*`: rax's menu ( rax's icons, tahoma 12, accent fills, shine on
colour swatches, dropdowns, colour picker with copy / paste, keybinds, the cog's config panel, rax's open / tab slide /
unroll animations ) with every family option inside it. Its `moves` table at the top moves any option to another tab / column.

## Scripts ( scripts.* )

For a lua tab in your own menu, so scripts can be turned on / off without the FH window.

| call | what it does |
|---|---|
| `scripts.list()` | `{ { name = "x.lua", loaded = bool, modified = unix seconds }, ... }` every script in the scripts folder ( `modified` = the file's last write time, 0 if it can't be read ) |
| `scripts.load(name)` / `scripts.unload(name)` | done right after this frame's callbacks ( a script may unload itself ), remembered for the next injection |
| `scripts.options()` | every visible `ui.*` control of every loaded script, in the same rows as `family.options()` ( `tab` = `"lua/<script>"`, extra field `script` ). Their `key`s ( `"lua:<script>:<index>"` ) work with `family.get` / `set` / `press` / `shown`; `set` runs the control's change callback and saves it, like the scripting page. Controls hidden with `el:visible(false)` are left out. |

A script that takes the menu over should always give a way back: a lua tab with `scripts.*`, and / or a button with
`menu.takeover(false)`. `rax_menu.lua` has both ( the lua tab and "fh menu" in the cog panel ).

## Family's esp ( esp.* )

Script flags go **inside family's own flag list** ( family.dll's esp, hooked 1:1 ): same font, same spacing, family's
dormant fade, listed under family's flags. Nothing to draw yourself.

| call | what it does |
|---|---|
| `esp.add_flag(name, fn [, r, g, b, a ])` | `fn(player)` is asked every frame for each player; return `nil` / `false` = no flag, `true` = `name`, a string = that text ( 15 chars max ); a colour may follow: `return "LOW", 255, 80, 80` |
| `esp.remove_flag(name)` | |
| `esp.get_box(player)` | `x, y, w, h, alpha, flags_bottom`: family's box the last time it drew that player, its fade, and the y under its last flag; `nil` when family isn't drawing that player |
| `esp.is_hooked()` | `false` when this family.dll build doesn't match ( flags then don't show, the rest still works ) |

## Players ( entity.* additions )

From a snapshot the game thread takes every frame, safe to read anywhere.

| call | what it does |
|---|---|
| `entity.get_players([ enemies_only [, include_dormant ] ])` | `{ index, ... }` alive players |
| `entity.get_player(index)` | `{ name, team, health, armor, alive, dormant, enemy, is_local, origin, eye, velocity, mins, maxs }` ( vectors have `x y z` and `[1] [2] [3]` ) |
| `entity.get_origin(index)`, `entity.get_eye_position(index)` | `x, y, z` |
| `entity.is_enemy / is_alive / is_dormant(index)`, `entity.get_player_name(index)` | |
| `entity.get_bbox(index)` | `x, y, w, h`: family's box when it draws the player, else the usual 8-corner box |
| `render.world_to_screen(x, y, z)` | `sx, sy`, `nil` behind the camera ( the game's matrix ) |

`examples\esp_flags.lua`: ZOOM / low HP / FAST flags in family's list, text under the flags, a line to the head.


## 1.1 additions

Everything below was checked statically (family.dll in IDA 13339, client.dll from `D:\2018\csgo\bin\client.dll` read with pefile + capstone because the client IDA instance had crashed). Nothing was tested in game. "verified" = read from the binary code; "unverified" = inferred, see the note.

### Animation callbacks

| callback | when |
|---|---|
| `resolver.pre_anim(ctx)` | In AimPlayer::UpdateAnimations (0x10022EBC), right before the game's `CCSGOPlayerAnimState::Update` call. The animstate still holds the previous update. |
| `resolver.post_anim(ctx)` | Right after that call. The animstate and the entity poses are fresh. Family has not yet copied the poses to rec+0x390 (0x100243F9), not read abs angles into rec+0x78 (GetAbsAngles after it), and the bones are built later (thread pool batch in ProcessPacket). |

Thread: the game/main thread, inside family's ProcessPacket, sequential per player, the same thread as the stand / walk / air callbacks. Lua is never called from family's bone thread pool. The game update itself is called without the lua lock held.

Order per record: ResolveAngles is called inside UpdateAnimations at 0x10023E82, BEFORE the anim call site 0x100242C9, so it is `pre_stand/walk/air` -> `on_stand/walk/air` -> `pre_anim` -> `post_anim`. In the anim callbacks the resolved yaw (rec+0x64) is final and the animstate eye yaw is the resolved one.

`ctx.kind` is `"anim"`. `ctx.post` is false in pre_anim and true in post_anim. `ctx:set_yaw` writes rec+0x64 at once, but in the anim callbacks family has already used it for this update: its effect there is unverified (use the stand / walk / air callbacks to change the yaw). `set_pose` / `set_abs_yaw` / `set_animstate` in `pre_anim` are overwritten by the game update; use them in `post_anim`.

Between the update and family's pose copy, family calls sub_1000D0EE(entity) and sub_10026AF8(0) (not decoded; they do not look like pose writers, unverified). After the copy, 0x10024460 may set rec+0x7C from data+0x420. This is why the example script reads its written values back from the previous record.

Only the call at 0x100242C9 is patched. The game update pointer 0x101C62B8 is also called at 0x1007B541, 0x1007C1E9 and 0x100848D2 (not hooked, not decoded; possibly the local player or other paths). No back-edge to the site was found in the UpdateAnimations disassembly, so it runs once per record (static read, unverified in game).

Patch / unpatch of the 6 bytes is a plain write (not under MinHook's thread freeze). The stub returns to call+6, so a thread inside the update during unpatch returns to a valid instruction. A thread exactly executing the 6 bytes while they are written is a known (very small) risk; `lua_api::initialize` / `shutdown` should run while family is not processing packets.

Before pre_anim the addon copies the whole animstate (0x344 bytes) per player: `ctx:prev_animstate()`.

### ctx methods (1.1)

| method | what it does |
|---|---|
| `ctx:animstate()` | Table of the live animstate fields (below) plus `address`. nil when there is none. |
| `ctx:skip([on])` | 1.6: family never targets this record ( no points, no backtrack, no lerp ). See "1.6 additions". |
| `ctx:prev_animstate()` | The same fields from the copy taken right before this update. nil before the first one. |
| `ctx:set_animstate{ field = value, ... }` | Writes the named fields into the live animstate (vectors as `{x=,y=,z=}`). Returns the number written. Unknown names are ignored. |
| `ctx:set_pose(i, raw)` | Queues entity pose `i` (model index, raw 0..1). Written to `m_flPoseParameter` when the callback returns, before family copies poses into the record. |
| `ctx:set_abs_yaw(yaw)` | Queues abs angles (0, yaw, 0), written with family's SetAbsAngles wrapper when the callback returns. Family then reads them into rec+0x78. Disabled if the wrapper bytes do not match. |
| `ctx:entity_pose(i)` | Live entity pose `i` (raw). |
| `ctx:pose_index(param)` | Model pose index for a PLAYER_POSE_PARAM (`api.POSE_*`), from the animstate pose cache at +0x1B0 (12 bytes each: init byte, index at +4; layout from the game source, unverified in the binary). nil when not initialised. |
| `ctx:layer(i [, "prev"])`, `ctx:pose(i [, "prev"])` | The optional `"prev"` reads the previous record. nil when there is none. |

New ctx fields: `abs_yaw` (rec+0x7C), `prev_abs_yaw`, `prev_record` (address), `strafing` (netvar `m_bStrafing`), `thread`.

Animstate fields (offsets in CCSGOPlayerAnimState, csgo 2018; v = confirmed from client.dll code, others from the rax struct): last_update_time 0x6C v, last_update_frame 0x70, last_update_increment 0x74, eye_yaw 0x78 v, eye_pitch 0x7C, foot_yaw 0x80 v, foot_yaw_last 0x84, move_yaw 0x88 v, move_yaw_ideal 0x8C, move_yaw_current_to_ideal 0x90, time_to_align_lower_body 0x94, primary_cycle 0x98 v, move_weight 0x9C, move_weight_smoothed 0xA0, duck_amount 0xA4 v, duck_additional 0xA8, position 0xB0, position_last 0xBC, velocity 0xC8, velocity_normalized 0xD4, velocity_length_xy 0xEC v, velocity_length_z 0xF0, speed_as_portion_of_run_top_speed 0xF4, speed_as_portion_of_walk_top_speed 0xF8 v, speed_as_portion_of_crouch_top_speed 0xFC v, duration_moving 0x100 v, duration_still 0x104 v, on_ground 0x108 v, landing 0x109 v, jump_to_fall 0x10C, duration_in_air 0x110, left_ground_height 0x114, land_anim_multiplier 0x118, walk_to_run 0x11C v, landed_on_ground_this_frame 0x120, left_the_ground_this_frame 0x121, in_air_smooth_value 0x124, on_ladder 0x128, walk_to_run_state 0x134, adjust_started 0x138, strafe_change_weight 0x190, strafe_sequence 0x19C, strafe_changing 0x1A0, duration_strafing 0x1A4, aim_yaw_min 0x330 v, aim_yaw_max 0x334 v, aim_pitch_min 0x338, aim_pitch_max 0x33C.

The animstate pointer offset is read at run time from family.dll+0x16F168 (sanity 0x100..0x10000).

### Shots

| callback | argument |
|---|---|
| `resolver.on_shot(shot)` | Right after family's Shots::OnShotFire. Predicted damage is not decoded (only the `point` entry address is given). `{ id, target, tick, time, record, yaw (rec+0x64), mode (rec+0x420), hitbox, aim_value, point, label }`. `label` = family's shot label ("predicted", "estimated", "held", "rf n##n", ...). `hitbox` = point+100 (stored by family at shot+204, meaning unverified). `aim_value` = OnShotFire arg 6 (unverified). |
| `resolver.on_shot_result(shot)` | Same fields plus `{ hit, reason, text, target_point, hurt_hitgroup, damage, health, latency }`. The hurt part is a hitgroup (player_hurt has no hitbox). |

`reason` is `spread`, `resolver`, `occlusion`, `prediction`, `death` or `unknown`. It comes from family's miss log line ("missed ... due to X"): fake angles / animations / fake lag -> resolver, client latency -> prediction, target death -> death, dormant / other -> unknown. `text` is the full family line.

Pairing is a heuristic FIFO: player_hurt (attacker = local) marks the oldest open shot on that victim as hit; a miss line finishes the oldest open shot without a reason; "missed target point" lines attach to the oldest hit shot. No line and no hurt within 1.5 s -> `unknown`.

Requirements: family only prints miss lines while its log option at 0x101BD8C4 item 0 is on (label not identified), and overlays.cpp's notify hook must be installed. Without them every miss is `unknown`.

### Game events

`client.set_event_callback(name, fn)` now also receives `player_hurt`, `player_death`, `round_start`, `bullet_impact` and `weapon_fire`, called with one table: the event's keys (`userid`, `attacker`, `health`, `dmg_health`, `hitgroup`, `weapon`, `headshot`, `x`, `y`, `z`, ...) plus `userid_index` / `attacker_index` / `assister_index` (entity indices). Registered in `events.cpp` (`lua_event`), game thread.

### Per-player memory

| function | what it does |
|---|---|
| `api.store(idx)` | A table for that player. Kept until the map changes (server_spawn) or another player takes the slot (entity pointer + userid checked on every call). |
| `api.store_reset(idx)` | Drops it. |
| `api.global_store()` | One table per script, until the script is unloaded. |

### Control

| function | what it does |
|---|---|
| `api.force_yaw(idx, yaw [, shots])` | rec+0x64 of each new record of that player = yaw, written after all scripts' stand / walk / air callbacks. With `shots`, it is cleared after that many family shots at him. `api.force_yaw(idx, nil)` clears. |
| `api.force_mode(idx, mode)` | rec+0x420 (resolve mode) of each new record. nil clears. |
| `api.get_force(idx)` | `yaw|nil, shots_left, mode|nil`. |

Per-player body aim, skip, minimum damage and hit chance: see "1.5 additions: aimbot" ( `aimbot.set_player` / `aimbot.on_target` ). Skip one record: `ctx:skip()` ( 1.6 ). Per-player safe point is still not exposed.

### Helpers

| function | what it does |
|---|---|
| `api.first_sequence_anim_tag(idx, seq, tag [, start, end])` | Calls client.dll `C_BaseAnimating::GetFirstSequenceAnimTag` (2018: 0x101A1C20, found by pattern; fallback via its call in SetUpMovement 0x103B8DE9). Returns the cycle, or nil + error. The game only returns tags in [0,1) and ignores start / end (its third argument is unused), so start / end are applied afterwards: a cycle outside [start, end) returns start. Game thread only. |
| `api.ANIMTAG_STARTCYCLE_N .. NW` | 1..8 (client.dll name table 0x108A1648, verified). |
| `api.POSE_*` | PLAYER_POSE_PARAM order (LEAN_YAW 0 .. MOVE_BLEND_CROUCH_WALK 19). Use `ctx:pose_index` for model indices. |
| `api.LAYER_*` | Animation layer slots 0..12. |
| `api.hooks()` | `{ ResolveStand, ResolveWalk, ResolveAir, OnShotFire, AnimUpdate, SetAbsAngles, MissLog, AnimTag, anim_pre_calls, anim_post_calls, shots, miss_lines, game_thread }`. |
| `math.angle_diff(dst, src)` | rax / game AngleDiff, ±180. |
| `math.normalize(a)`, `math.clamp(v, lo, hi)`, `math.lerp(t, a, b)` (= a + (b-a)*t), `math.approach_angle(target, value, speed)` (game ApproachAngle), `math.clamp_cycle(c)` | |
| `engine.trace_line(x1,y1,z1, x2,y2,z2 [, skip_idx [, mask]])` | IEngineTrace::TraceRay, default `engine.MASK_SHOT`. Returns `{ fraction, endpos = {x,y,z}, entity, hitgroup, hitbox, startsolid, allsolid }`. Game thread only. |
| `entity.get_bone_position(idx, bone)`, `entity.get_hitbox_position(idx, hitbox)` | From the entity's bone cache (the game's last SetupBones, not family's record matrices). Hitbox = center of the box in hitbox set 0. |
| `entity.get_local_eye()` | Local origin + m_vecViewOffset. |

Not exposed: family's autowall. Its signature is not decoded and family runs it on its thread pool, so calling it from Lua is not safe.

### Example: `examples/resolve_move_post_update.lua`

Port of rax `Resolver::ResolveMovePostUpdate` (resolver.cpp:344) and the pose part of `AimPlayer::HandleBones`. Install it to `Documents\family_addon\scripts\`. It prints the hook state, callback firing, move start detection (or why not), matched start tag, written foot / move yaw, a read-back at the next update (does the previous record's abs yaw / body yaw pose still hold what was written, or did family overwrite it) and a verdict `[move post update] WORKING` / `NOT WORKING: <reason>`. Pose ranges (body yaw ±60, move yaw / strafe ±180) are not read from the model; the script checks them against the game's own poses each update and prints `range check ok / MISMATCH`.


## 1.2 additions

Engine snapshot, cvars, the material system, files and json. Built clean; **nothing here was tested in game** (no game
from the build machine). What was checked: the vtable indices below against south's verified `remap.cpp` numbers, the
addon's own headers and the 2018 source; the json code standalone against all nine `remaps\*.json` sheets; both example
scripts against a mock of this API.

### Threading (why materials are asynchronous)

`CMaterialSystem::Lock()` on the main thread first waits for the render thread's queued frame
(`materialsystem/cmaterialsystem.cpp`: `m_pActiveAsyncJob->WaitForFinishAndRelease()`). That frame is where Present runs
the scripts' `paint` under the Lua lock. `FindVar`, `GetPropertyFlag` and `ColorModulate` can precache, which takes that
lock. `FindTexture` can download a texture, and `Refresh` uncaches and precaches. So a material call made from Lua (with
the Lua lock held) could freeze the game.

Lua therefore never calls the material system:

- `materials.find / list / for_each` read a **snapshot** of the loaded materials. The game thread builds it outside the
  Lua lock (`lua_api::paint_surface`) when a level loads, when the material count changes (checked at most once a
  second), or after `materials.rescan()`.
- Every write (`set_var`, `set_texture`, `reload`, ...) and every read that needs the game (`info`, `get_var`,
  `materials.texture`) is **queued**. The game thread runs the queue each frame in `paint_surface`, without the Lua lock,
  with a ~4 ms budget (the rest waits for the next frame).
- Reads return `nil` (pending) the first time. Ask again on a later frame and the answer is there, cached until the level
  changes.
- All of it can be called from any callback (`paint`, `menu`, game events, resolver callbacks). The game is only touched
  on the game thread.

`cvar.set` is queued the same way. `cvar.get_*` reads directly.

In queued rendering (`mat_queue_mode 2`, the default on multicore) the game itself defers a var setter from the main
thread to the render thread. So a value you set shows up in `get_var` a frame or two later.

### engine

| call | returns |
|---|---|
| `engine.get_map_name()` | Short level name (`"de_dust2"`, a workshop map's last path part is up to the game). `""` when not in game. Updated every frame on the game thread. |
| `engine.is_in_game()` | `bool`. |

### cvar

| call | what it does |
|---|---|
| `cvar.get_float(name)` / `cvar.get_int(name)` / `cvar.get_string(name)` | The value, or `nil` when there is no such cvar. |
| `cvar.exists(name)` | `bool`. |
| `cvar.set(name, value)` | Queued, so it applies on the game thread next frame. A number sets a float, an integer or boolean sets an int, a string sets the string. It goes through `ConVar::SetValue` directly, so cheat-flagged cvars (`fog_override`, `mat_ambient_light_r`, ...) work without `sv_cheats`. The first `set` of each cvar by each script remembers the old string value. |
| `cvar.restore(name)` / `cvar.restore_all()` | Puts back what this script changed (queued). |

**Restore on unload is automatic.** When a script is unloaded or reloaded, every cvar it changed is put back on the next
game frame. If the whole addon is unloaded from a thread other than the game thread, the restores are dropped.

### materials

| call | returns |
|---|---|
| `materials.find(path [, group])` | A handle, or `nil`. The match is the exact name, case-insensitive. Error materials are never in the snapshot. `group` (e.g. `"World textures"`) must match exactly when given. |
| `materials.list([group_prefix])` | `{ handle, ... }`. All materials, or those whose texture group starts with the prefix. |
| `materials.for_each(group_prefix or nil, fn(handle, name, group))` | Calls `fn` for each. Return `false` from `fn` to stop. |
| `materials.count()`, `materials.ready()` | Snapshot size. `ready` = in game, snapshot built and no rescan pending. |
| `materials.generation()` | Goes up on every level change. Handles from an older generation are dead. |
| `materials.rescan()` | Rebuilds the snapshot next frame. |
| `materials.texture(path [, group])` | `true` (the texture exists), `false` (error or missing texture, checked like remap.cpp: `ITexture::IsError` or the name `"error"`), `nil` (being looked up, ask again next frame). `group` defaults to `"World textures"`. Use `"CubeMap textures"` for env maps. |
| `materials.pending()` | Jobs still queued. |
| `materials.stats()` | `{ pending, done, refused, dropped }`. `refused` = a write that did not happen (var not found, error texture). `dropped` = a job for a material that is gone. |
| `materials.restore_all()` | Puts back everything this script changed (queued). |
| `materials.FLAG_NO_DRAW` (4), `FLAG_VERTEXALPHA` (128), `FLAG_ALPHATEST` (256), `FLAG_ADDITIVE` (65536), `FLAG_TRANSLUCENT` (2097152) | `MATERIAL_VAR_*` bits. |

**Handle methods.** A handle is a table `{ ptr, gen, name, group }` with these methods:

| method | what it does |
|---|---|
| `:get_name()`, `:get_group()` | From the snapshot. |
| `:is_valid()` | `false` once the level changed. |
| `:is_error()` | `true` for a dead handle, or when `:info()` found an error material. |
| `:info()` | `{ needs_lightmap, needs_bumped_lightmaps, flags, basetexture, error }`, or `nil` (pending). `flags` = the `$flags` int. `basetexture` = the texture name in `$basetexture`. |
| `:needs_bumped_lightmaps()`, `:needs_lightmap()` | `bool`, or `nil` (pending). From `IMaterial::GetPropertyFlag` 3 / 0. A world surface without bumped lightmaps turns black with a bump map: skip bump params on it (remap.cpp). |
| `:get_flag(mask)` | `bool`, or `nil` (pending), from `$flags`. |
| `:get_var(name)` | `value, type`. The value is a number (float), integer (int), `{ x, y, z }` (vector), or string (texture name, `"env_cubemap"`, string, or the game's text for other types). `type` is `"float" "string" "vector" "texture" "int" "fourcc" "undefined" "matrix" "material" "unknown"`. Returns `nil, "pending"` (asked, try next frame) or `nil, "missing"` (no such var). |
| `:set_var(name, value)` | A number sets a float, a boolean sets an int (1/0), a string sets a string value, `{ r, g, b }` sets a vector (missing parts are 0; one element sets a float). |
| `:set_int(name, i)` | Sets an int. |
| `:set_texture(name, texture_path [, group])` | `FindTexture` on the game thread. An error texture is **refused**: the var stays as it was and `stats().refused` goes up. Check `materials.texture()` first if you need to know. |
| `:color_modulate(r, g, b)`, `:alpha_modulate(a)` | `IMaterial::ColorModulate` / `AlphaModulate` (`$color` / `$alpha`). |
| `:set_flag(mask, on)` | `IMaterial::SetMaterialVarFlag`. |
| `:recompute()` | `RecomputeStateSnapshots`. Needed after new textures, detail or blend params, which change the shader combos. |
| `:reload()` | `IMaterial::Refresh`: reloads the vmt. Whatever this script had remembered for that material is dropped, because the vmt values are back. |
| `:restore()` | Puts back what this script changed on that material (queued). |

**How restore works.** The addon keeps every original in C++, per script and per material. Before a script's first write
to a var, the addon reads that var and stores it:

- float, int, vector or string: the value.
- texture: the texture pointer, with a reference held.

It also holds a reference on the material, so a restore after a map change never touches freed memory. Restore writes
those values back, then calls `RecomputeStateSnapshots`.

If an original can't be written back by value, restore falls back to `Refresh` (a vmt reload, which is what remap.cpp
uses to revert). That covers `env_cubemap`, undefined, matrix and material vars.

Restore runs on `restore()` / `restore_all()` and on unload or reload of the script (automatic). References are released
about 90 frames later, after the game's queued writes have run.

A var that is written back and then changed again within about a second keeps the original value, not the half-applied
read.

### file (scripts folder only)

| call | what it does |
|---|---|
| `file.read(path)` | The contents, or `nil, err`. |
| `file.write(path, text)` | `true`, or `false, err`. Creates subfolders as needed. |
| `file.list([dir])` | `{ "a.json", "sub/", ... }`, sorted. Folders end with `/`. |
| `file.exists(path)` | `bool`. |

Paths are relative to `Documents\family_addon\scripts\`. `..`, `.`, drive letters (`:`) and leading `/` or `\` are
rejected.

### json

| call | what it does |
|---|---|
| `json.decode(text)` | The value, or `nil, "error at byte N"`. Objects become tables, arrays become sequences (from 1), and `null` becomes `json.null`. Integers stay integers. A UTF-8 BOM is skipped. |
| `json.encode(value [, pretty])` | Text, or `nil, err`. A table with keys exactly `1..n` becomes an array. Other tables become objects with sorted keys. An empty table becomes `[]`. `pretty` = `true` (tabs) or an indent string. |
| `json.null` | The null sentinel. |

No dependency: it is about 200 lines in `lua_api.cpp`.

### ui

`ui.label(text):set(new_text)` changes a label's text, for status lines. It is not saved to the cfg.

### vtable indices used (2018 csgo, x86)

| interface | index | function | source |
|---|---|---|---|
| IVEngineClient | 26 | IsInGame | the addon's `IVEngineClient.hpp` count; already used through `g_engine->IsInGame()` (overlays.cpp, lol_particles.cpp) |
| IVEngineClient | 53 | GetLevelNameShort | south `remap.cpp` `ENGINE_GETLEVELNAMESHORT` (verified on 2018); the addon header count agrees |
| IMaterialSystem | 86 / 87 / 88 / 89 / 90 | FirstMaterial / NextMaterial / InvalidMaterial / GetMaterial / GetNumMaterials | the addon's `IMaterialSystem.hpp` count; remap.cpp notes "source 86, the same +5 as FindMaterial / FirstMaterial" |
| IMaterialSystem | 91 | FindTexture(name, group, complain, flags) | remap.cpp `MATSYS_FINDTEXTURE` (verified), called with remap.cpp's 4 arguments |
| IMaterial | 0, 1, 11, 12, 13, 16, 27, 28, 29, 30, 42 | GetName, GetTextureGroupName, FindVar, Increment/DecrementReferenceCount, RecomputeStateSnapshots, AlphaModulate, ColorModulate, SetMaterialVarFlag, GetMaterialVarFlag, IsErrorMaterial | source `imaterial.h` order, anchored on remap.cpp's verified 32 / 37; the addon's `IVModelRender.hpp` IMaterial counts the same |
| IMaterial | 32 | GetPropertyFlag (0 needs lightmap, 3 needs bumped lightmaps) | remap.cpp (verified: "switches on property 0 and 3") |
| IMaterial | 37 | Refresh | remap.cpp (verified) |
| IMaterialVar | 4, 5, 6, 11 | SetFloatValue, SetIntValue, SetStringValue, SetVecValue(x, y, z) | the addon's `IVModelRender.hpp` (already in use); source order with MSVC's reversed overloads |
| IMaterialVar | 0, 7, 15, 27, 28, 29, 31 | GetTextureValue, GetStringValue, SetTextureValue, GetIntValueInternal, GetFloatValueInternal, GetVecValueInternal(float*, int), VectorSizeInternal | south `astral/studiorender.h` (in use there); source `imaterialvar.h` order |
| IMaterialVar | byte +28, low 4 bits | var type | source member layout (vptr, `m_pStringVal` +4, `m_intVal` +8, `m_VecVal` +12, `m_Type:4` +28). **Not verified in the binary.** Values outside 0..8 are treated as unknown, and restore then uses Refresh. |
| ITexture | 0, 15 | GetName, IsError | remap.cpp (IsError verified: `mov eax, [ecx+24h] ; and eax, 1`) |
| ITexture | 10, 11 | Increment/DecrementReferenceCount | source `itexture.h` order, anchored on IsError 15 |
| ConVar | (class methods) | GetFloat, GetInt, SetValue(const char* / float / int) | the addon's `ConVar` class, the same virtual calls hooks.cpp and helpers/utils.cpp make. `GetString` is the addon's inline read of `m_pParent->m_Value` (SEH wrapped, unverified on engine cvars) |

Every engine and material call goes through a small `__try` helper.

### Examples

**`examples/remap.lua`** is a port of south's `remap.cpp`. Install it to `scripts\` and the sheets to `scripts\remaps\*.json`.

- **Style.** The style combo lists the json files. Each file is one style: builtin, xmas, halloween, more snowy, modern
  clean, venetian marble, tuscan inferno, industrial slate, desert palace.
- **Sheet modes:**
  - auto: best coverage, with a name-match bonus. Below 60 % it falls back to the universal pass.
  - every sheet.
  - forced map.
- **Variants.** Map variants as in remap.cpp. Themed styles, variants, unmapped maps and "every sheet" also fill the rest
  of the world with remap.cpp's classifier and texture pools (the universal pass).
- **Applying.**
  - Waits 2 s on a new map, then applies 24 materials a frame (a slider).
  - Skips bump params on surfaces without bumped lightmaps.
  - Leaves a whole entry alone if one of its textures is an error texture. A missing cubemap is only skipped.
  - Never gives translucent or decal surfaces opaque textures.
  - Restores on style change, map change and unload.
- **Status.** Shows remap.cpp's status / progress lines.
- **Not ported:** remap.cpp's night-mode `$color` multiply and the sheets' `nightmode` blocks. The addon has no access to
  family's world colour.

**`examples/weather.lua`** draws rain, storm, snow, ash and embers as world-space particles around the eye
(`entity.get_eye_position`), projected with `render.world_to_screen`.

- **Particles.** Recycled around the camera, re-scattered on a teleport, capped at 1500.
- **Wind.** An env_wind-like model (average 20..50, gusts 100..250, speeds up fast and calms down slowly) with a
  direction slider.
- **Look.** Depth fade (near, far and age). Rain splashes at the local feet height (a guess, since there are no traces).
- **Fog and ambient.** Optional fog (`fog_override` and friends, skybox too) and ambient tint (`mat_ambient_light_*`)
  through `cvar.set`, put back on unload.
- **Limits.** There is no behind-wall fade, because `engine.trace_line` is game-thread only and `paint` is the render
  thread.


## 1.3 additions

These calls let a script redraw another cheat's menu by making the same ImGui / ImDrawList calls in the same order. They add fonts loaded from TTF / OTF files, the whole ImDrawList shape and path API, textures (raw RGBA and PNG), clipping, a choice of draw list, and the menu's glass blur. Also new: `client.latency / system_time / unix_time` and `family.bind_state`.

The build is clean. **Nothing here was tested in game.** What was checked:
- `examples/draw_test.lua` passes the syntax check, and its `paint` callback ran 7 frames against a strict mock of this API. The mock rejects unknown names, wrong argument counts and non-finite numbers.
- The font atlas steps were run in a standalone test program, linked against the addon's own ImGui 1.91.8 and FreeType objects:
  - Removing the script fonts and adding them back, three times in a row.
  - Merging Font Awesome into NotoSans: glyph U+F013 is found in the body font.
  - A bad font file: the build fails and the rollback works.
  - The WIC PNG decode.

### Names: `draw.*` and `render.*`

Every new call is in the new global `draw`.

The old `render.*` forms are unchanged. The new calls whose names were free are also copied into `render`, so `render.load_font`, `render.text_ex`, `render.image`, `render.blur`, `render.triangle_filled`, `render.path_*` and the rest work too.

These old `render` names keep their old forms. Use `draw.` for the ImDrawList 1:1 forms:

| name | old `render` form | 1:1 form |
|---|---|---|
| `rect`, `rect_filled` | `(x, y, w, h, r, g, b, a [, rounding])` | `draw.rect` / `draw.rect_filled`: two corners, flags, thickness |
| `line`, `circle`, `circle_filled` | old argument forms | `draw.line`, `draw.circle`, `draw.circle_filled` (segments, thickness) |
| `triangle` | **filled** | `draw.triangle` is the outline; `draw.triangle_filled` / `render.triangle_filled` is filled |
| `push_clip`, `pop_clip` | `(x, y, w, h)`, its own stack | `draw.push_clip(x0, y0, x1, y1 [, intersect])` |

**Arguments.**
- Coordinates are screen pixels and must be finite numbers within ±1e7. NaN or inf raises an error.
- Every colour is 4 numbers `r, g, b, a` (0-255) and comes where ImGui puts its `ImU32`. In the tables below, `rgba` stands for those 4 numbers.
- `flags` are ImDrawFlags. Use the constants on `draw`: `CLOSED`, `ROUND_TL`, `ROUND_TR`, `ROUND_BL`, `ROUND_BR`, `ROUND_TOP`, `ROUND_BOTTOM`, `ROUND_LEFT`, `ROUND_RIGHT`, `ROUND_ALL`, `ROUND_NONE`. As in ImGui, flags 0 with a rounding above 0 rounds all four corners.
- Segment counts are capped at 512 (0 = ImGui picks). Point tables and paths hold at most 8192 points. Thickness is capped at 0..1000.

### Where the drawing goes (layers)

All draw calls, text and images work only inside the `paint` / `menu` callbacks. Outside them they raise an error.

| call | |
|---|---|
| `draw.set_layer(name)` | Picks the draw list for the next `draw.*` calls and returns the previous layer's name. The layer goes back to `"foreground"` after every callback. |
| `draw.get_layer()` | The current layer's name. |

| layer | draws |
|---|---|
| `"foreground"` (default) | `ImGui::GetForegroundDrawList()`: on top of everything, including the FH menu window, the hud and the cursor. Use it for takeover menus. |
| `"background"` | `ImGui::GetBackgroundDrawList()`: under every ImGui window. This is the list old `render.*` uses in `paint`. |
| `"window"` | A full-screen, borderless, no-input ImGui window kept at the back (`NoBringToFrontOnFocus`). It is above the background list and under the menu / hud windows. |

Old `render.*` calls are not affected by the layer.

### Clipping

| call | |
|---|---|
| `draw.push_clip(x0, y0, x1, y1 [, intersect = true])` | `ImDrawList::PushClipRect` on the current layer. |
| `draw.push_clip_fullscreen()` | `PushClipRectFullScreen`. |
| `draw.pop_clip()` | Pops the most recent `draw` clip, on the layer it was pushed on. |

At most 64 clips can be nested. Clips still pushed when a callback returns are popped then. Half-built paths are cleared then too.

### Shapes (ImDrawList 1:1)

| call | ImDrawList |
|---|---|
| `draw.line(x0, y0, x1, y1, rgba [, thickness = 1])` | `AddLine` |
| `draw.rect(x0, y0, x1, y1, rgba [, rounding = 0, flags = 0, thickness = 1])` | `AddRect` |
| `draw.rect_filled(x0, y0, x1, y1, rgba [, rounding, flags])` | `AddRectFilled` |
| `draw.rect_filled_multicolor(x0, y0, x1, y1, rgba_upper_left, rgba_upper_right, rgba_bottom_right, rgba_bottom_left)` | `AddRectFilledMultiColor` (20 arguments) |
| `draw.quad(x1, y1, ... x4, y4, rgba [, thickness])` / `draw.quad_filled(...)` | `AddQuad` / `AddQuadFilled` |
| `draw.triangle(x1, y1, x2, y2, x3, y3, rgba [, thickness])` / `draw.triangle_filled(...)` | `AddTriangle` / `AddTriangleFilled` |
| `draw.circle(cx, cy, radius, rgba [, segments = 0, thickness = 1])` / `draw.circle_filled(cx, cy, radius, rgba [, segments])` | `AddCircle` / `AddCircleFilled` |
| `draw.ngon(cx, cy, radius, rgba, segments [, thickness])` / `draw.ngon_filled(cx, cy, radius, rgba, segments)` | `AddNgon` / `AddNgonFilled` (segments at least 3) |
| `draw.ellipse(cx, cy, rx, ry, rgba [, rot = 0, segments = 0, thickness = 1])` / `draw.ellipse_filled(cx, cy, rx, ry, rgba [, rot, segments])` | `AddEllipse` / `AddEllipseFilled` |
| `draw.bezier_cubic(x1, y1, x2, y2, x3, y3, x4, y4, rgba, thickness [, segments])` | `AddBezierCubic` |
| `draw.bezier_quadratic(x1, y1, x2, y2, x3, y3, rgba, thickness [, segments])` | `AddBezierQuadratic` |
| `draw.polyline({ x1, y1, x2, y2, ... }, rgba [, flags (draw.CLOSED), thickness])` | `AddPolyline` |
| `draw.convex_poly_filled({ ... }, rgba)` / `draw.concave_poly_filled({ ... }, rgba)` | `AddConvexPolyFilled` / `AddConcavePolyFilled` |

### Path

| call | ImDrawList |
|---|---|
| `draw.path_clear()` | `PathClear` |
| `draw.path_line_to(x, y)` / `draw.path_line_to_merge_duplicate(x, y)` | `PathLineTo` / `PathLineToMergeDuplicate` |
| `draw.path_arc_to(cx, cy, radius, a_min, a_max [, segments = 0])` | `PathArcTo` (radians) |
| `draw.path_arc_to_fast(cx, cy, radius, a_min_of_12, a_max_of_12)` | `PathArcToFast` (twelfths of a circle, integers) |
| `draw.path_elliptical_arc_to(cx, cy, rx, ry, rot, a_min, a_max [, segments])` | `PathEllipticalArcTo` |
| `draw.path_bezier_cubic_curve_to(x2, y2, x3, y3, x4, y4 [, segments])` / `draw.path_bezier_quadratic_curve_to(x2, y2, x3, y3 [, segments])` | `PathBezierCubicCurveTo` / `PathBezierQuadraticCurveTo` |
| `draw.path_rect(x0, y0, x1, y1 [, rounding, flags])` | `PathRect` |
| `draw.path_fill_convex(rgba)` / `draw.path_fill_concave(rgba)` | `PathFillConvex` / `PathFillConcave` (both clear the path) |
| `draw.path_stroke(rgba [, flags, thickness = 1])` | `PathStroke` (clears the path) |

The path belongs to the current layer's draw list.

### Vertex gradients

| call | |
|---|---|
| `draw.vtx_mark()` | A mark: the current layer plus that list's vertex count. |
| `draw.shade_verts_linear_color_gradient_keep_alpha(mark, x0, y0, x1, y1, rgba0, rgba1)` | `ImGui::ShadeVertsLinearColorGradientKeepAlpha` over every vertex added to the mark's list since the mark. This is how ImGui menus draw gradient rounded rects. |

A mark from an earlier frame or a list that shrank does nothing.

### Fonts

| call | |
|---|---|
| `render.load_font(path_or_name, size_px [, opts])` | Returns a handle (an integer), or `nil, error`. |
| `render.font_ready(h)` | `true` when built, `false` while queued, or `nil, error` (failed, freed or unknown). |
| `render.font_info(font)` | `size_px, ascent, descent, ready`. |
| `render.free_font(h)` | Stops handing the font out. This also frees fonts merged into it. |

**Where the file comes from.** `path_or_name` is tried in this order:
1. A file in the scripts folder (relative path, no `..`).
2. A file name in `C:\Windows\Fonts` (`"verdana.ttf"`).
3. A file name without the extension (`.ttf`, `.otf`, `.ttc` are tried).
4. A Windows font name (`"Segoe UI"`, `"Segoe UI Bold"`), looked up in the registry font list (machine, then user).

The file must start with a TrueType / OpenType tag and be at most 32 MB. `size_px` is 4..256.

**opts** (all optional):

| key | ImFontConfig | notes |
|---|---|---|
| `glyph_ranges = { { 0x20, 0xFF }, { 0xF000, 0xF8FF } }` | `GlyphRanges` | At most 64 ranges and 65536 codepoints. `ImWchar` is 16 bit in this build, so ranges stop at 0xFFFF. Default: the atlas default range (Basic Latin + Latin-1). |
| `merge = font` | `MergeMode` + `DstFont` | The glyphs go into that font (icon fonts). The handle you get back resolves to the target font. |
| `pixel_snap` | `PixelSnapH` | |
| `rasterizer_multiply` | `RasterizerMultiply` | 0..16 |
| `rasterizer_density` | `RasterizerDensity` | 0.25..4 |
| `oversample_h`, `oversample_v` | `OversampleH/V` | Stored, but **ignored**: the atlas is built with FreeType (see below). |
| `glyph_offset = { x, y }` | `GlyphOffset` | |
| `glyph_min_advance_x`, `glyph_max_advance_x` | `GlyphMinAdvanceX/MaxAdvanceX` | |
| `glyph_extra_spacing` | `GlyphExtraSpacing.x` | |
| `font_no` | `FontNo` | Index in a `.ttc`. |
| `freetype` | `FontBuilderFlags` | A number, or words: `"no_hinting no_autohint force_autohint light_hinting mono_hinting bold oblique monochrome color bitmap"`. |

**How a font is built.**
- **Rasterizer.** The addon builds its atlas with **FreeType** (`IMGUI_ENABLE_FREETYPE` in `imconfig.h`, `imgui_freetype.cpp`). FreeType has no oversampling: hinting comes from the `freetype` flags. `pixel_snap` and `rasterizer_multiply` work.
- **Queued, then built.** ImGui cannot add fonts during a frame. A request is queued and built in `lua_api::before_frame` (before `NewFrame`), so the handle is ready **on the next frame**. Use `render.font_ready`. Until then, `render.text_ex` draws with the default font and returns `false`.
- **One rebuild per frame.** Every request of a frame is built in one atlas rebuild. The rebuild re-rasterizes the whole atlas (astral's fonts too), which causes one hitch of some tens of milliseconds. The console prints the time and the atlas size.
- **What the rebuild does.**
  1. Removes the script fonts from the end of the atlas.
  2. Adds back every live script font, each followed by the fonts merged into it.
  3. Runs `Build()`.
  4. Writes the astral custom rects (glow, band, stars, search icons) again with `widgets::glow::FillRects` + `frame_atlas::FillRects`.
  5. Calls `ImGui_ImplDX9_InvalidateDeviceObjects()`, so `ImGui_ImplDX9_NewFrame` uploads the new font texture.
- **Astral's fonts are kept.** Their `ImFont*` stay valid, and astral's `fonts::Build` is never called again.
- **When the build fails.** If the new fonts break the build (bad data, or the atlas gets larger than the device's maximum texture size), they are marked failed and the build runs again without them. If that also fails, only astral's fonts are kept. The build itself runs inside SEH.
- **Limits.** 32 live fonts per script, 64 in all.
- **Reuse.** The same request again returns the existing handle. A request matching a font of an unloaded script that is still in the atlas revives that font with no rebuild (useful for "reload all").
- **Unload.** A script's fonts stop being handed out when it unloads. They stay in the atlas until the next rebuild.

### Text

| call | |
|---|---|
| `render.text_ex(font, size, x, y, rgba, text [, wrap_width])` | `ImDrawList::AddText(font, size, pos, col, text, end, wrap_width)`. Returns `true` when drawn with the requested font. |
| `render.measure_ex(font, size, text [, wrap_width])` | `w, h` from `ImFont::CalcTextSizeA(size, FLT_MAX, wrap_width, text)`. It is not rounded up like `ImGui::CalcTextSize`. |

- `font` is a handle, `"default"`, `"tahoma"`, `"verdana"`, or nil (default).
- `size` 0 or nil means the font's own size.
- Text is UTF-8 in and out. Lua 5.4 `"\u{f013}"` gives a Font Awesome glyph.
- There is no shadow. Draw it yourself, as the menu you port does.

### Textures

| call | |
|---|---|
| `render.texture_rgba(w, h, bytes)` | Returns a handle, or `nil, error`. `bytes` is a string of `w*h*4` bytes, r g b a per pixel, rows top to bottom. |
| `render.texture_png(path)` | Returns `handle, w, h`, or `nil, error`. The path is in the scripts folder (relative, no `..`). Decoded with WIC, as `astral/pages/preview.cpp` model_standin does, so png, jpg, bmp, gif and tiff all work. The alpha is straight. |
| `render.texture_size(h)` | `w, h`. |
| `render.free_texture(h)` | Frees the texture. |
| `render.image(tex, x0, y0, x1, y1 [, u0, v0, u1, v1 [, rgba]])` | `AddImage`. Returns `false` if the texture is unknown or failed. |
| `render.image_rounded(tex, x0, y0, x1, y1, u0, v0, u1, v1, rgba, rounding [, flags])` | `AddImageRounded`. |
| `render.image_quad(tex, x1, y1, ... x4, y4 [, u1, v1, ... u4, v4 [, rgba]])` | `AddImageQuad`. The default uvs are (0,0) (1,0) (1,1) (0,1). |

- **Format.** `D3DFMT_A8R8G8B8` in `D3DPOOL_MANAGED`, so a device reset needs nothing. Drawn by the DX9 backend with its linear sampler.
- **No sRGB read.** The game can leave sampler 0 with `D3DSAMP_SRGBTEXTURE` on, and `imgui_impl_dx9` does not reset it. That would darken a texture's colours (white texels stay white). Before the first `image` / `image_rounded` / `image_quad` of a frame, each draw list gets one `AddCallback` that sets `D3DSAMP_SRGBTEXTURE` to `FALSE` (`srgb_off` in `lua_api.cpp`). The Present hook's state block restores the game's value afterwards. Texels are sampled exactly as stored.
- **Where it is made.** The D3D texture is made on the render thread only: at once when the call runs there, otherwise at the first draw or in `before_frame`. Until then the pixels are kept in memory.
- **Limits.** 4096 × 4096 per texture, 256 per script, 64M pixels for all scripts together.
- **Release.** `free_texture` and unloading a script never release the texture at once, because the current frame may still draw it. It is released in the next `before_frame`, after that frame was presented. If the whole addon unloads while the render hook no longer runs, the textures leak (no D3D call off the render thread).

### Blur

`render.blur(x0, y0, x1, y1, rounding [, alpha = 1 [, flags [, light = false]]])` returns a bool.

It is the menu's glass blur (`astral/glass.cpp`): a draw callback plus a marker quad, read when the list is rendered. A new kind gives the blur alone, with no tint fog, rim or shadow, and its alpha is not scaled by the menu fade. It respects the current clip and draws under whatever the script draws after it on the same list.

| `light` | source |
|---|---|
| `false` | The shared screen blur: an eighth-size, several-pass blur of the frame, taken at the frame's first glass draw. That is the game frame when the FH window is open, else the frame as drawn so far. |
| `true` | `glass::Local`'s source: the frame so far at half size, two light passes, taken at the frame's first Local or light blur. |

It returns `false` and adds nothing when the glass can't draw: the shaders failed, the backbuffer is MSAA, or the targets are not made yet. Draw a solid fill then.

### client

| call | returns |
|---|---|
| `client.latency()` | `seconds, connected`. Net channel `GetAvgLatency(FLOW_OUTGOING) + GetAvgLatency(FLOW_INCOMING)`, read on the game thread every frame (`paint_surface`, SEH guarded). `0, false` with no net channel. |
| `client.system_time()` | `h, m, s, ms`: the local wall clock (`GetLocalTime`). |
| `client.unix_time()` | `seconds, ms`: UTC seconds since 1970 (`GetSystemTimeAsFileTime`). |

### family.bind_state

`family.bind_state(key)` returns `active, mode, vk`. It returns nothing when `key` is not a keybind.

**Family keybinds have no mode field.** The keybind element holds only the VK (+188) and a press callback (+220). Toggles are binds whose press callback flips a family global. Hold binds are read from the GUI key table by the feature. So:

- **`active`** is exactly what the addon's key bind list shows (`overlays.cpp` `BindActive`). It is family's own state for the decoded toggles (manual override sides, override_baim, override_resolver, override_damage, extended_latency, thirdperson), else the key is held (family's key table or `GetAsyncKeyState`).
- **`mode`** comes from that decoded table (IDA 13337, the comment above `ReadFam` in `overlays.cpp`):
  - `"toggle"`: the manual override sides, `override_resolver`, `extended_latency`, `thirdperson`, and `override_baim` unless aimbot option 0x16FEB8 item 7 makes it hold.
  - `"cycle"`: `override_damage`, which steps a value; -1 is off.
  - `"hold"`: `fakewalk`, `override_distortion`, `offsettp`, and any bind with no press callback (+220 is 0).
  - `"off"`: no key bound.
  - `nil`: a bind with a press callback that is not in the table, so the mode is unknown. It is not guessed.
  - Family has no `"always"` mode, so it is never returned.
- **`vk`** is the bound virtual key (0 = none).

Call it from `paint` / `menu`: it reads family memory (SEH guarded) and calls family's option check for override_baim.

### Example: `examples/draw_test.lua`

It uses every call above:
- **Fonts:** NotoSans from `scripts\neverlose\` with Font Awesome merged in (when `fa-solid-900.ttf` is there), Segoe UI Bold by font name, and verdana.ttf by file name.
- **Shapes:** rounded rects with corner flags, multicolour and vertex gradients, every shape and path call.
- **Textures:** an RGBA checkerboard and `scripts\draw_test.png` (a 64 px sample is next to the example), drawn plain, rounded and rotated with `image_quad`.
- **Clipping and blur:** nested clips and the blur under the panel.
- **Status lines:** latency, clock, unix time, and `family.bind_state` of the first family keybind.

A combo picks the layer, a checkbox turns on the light blur, and you can drag the panel by its title while the menu is open. It is copied to the scripts folder but not added to autoload.

## 1.4 additions: weather

`weather.*` drives the game's own weather. It is south's `ceffects.cpp` (a rebuild of the game's `game/client/c_effects.cpp`), ported into the addon as `ceffects.cpp` / `ceffects.hpp`. The streaks and flakes are world-space quads drawn through `IMatRenderContext`, not 2D drawing. The engine's own particle rain (`rain_fx.pcf`) plays with them, along with its splashes, the storm's lightning, dynamic lights and thunder. Nothing from Lua draws. The natives only store values, and the game thread uses them on its next frame. Every call can be made from any callback.

The build is clean. **Nothing here was tested in game.**

| call | what it does |
|---|---|
| `weather.set_type(n)` | South's menu item, `0`..`6`: off, rain, storm, snow, ash, embers, snow (tracers). Inside it maps to c_effects types: rain = streaks + particle rain, storm = heavier streaks + particle storm + thunder, snow = snow fall emitter, ash = ash flecks, embers = embers, snow (tracers) = the precipitation snow streaks. |
| `weather.types` | `{ "off", "rain", "storm", "snow", "ash", "embers", "snow ( tracers )" }`. `weather.types[n + 1]` is item `n`, so it can be passed straight to `ui.combo`. |
| `weather.set_density(v)` | `1`..`200` (%), default 100. This is the precipitation entity's density (its render alpha). |
| `weather.set_wind(v)` | `0`..`100` (%), default 20. 20 % is env_wind's own speeds. |
| `weather.set_colors(mode)` | `0` the game's colours, `1` one colour, `2` two colours (every drop, flake or ember is one of the two). |
| `weather.set_color(r, g, b [, a])` / `weather.set_color2(r, g, b [, a])` | The colours, 0-255. Defaults are 255 255 255 255 and 255 100 255 255. |
| `weather.set_thunder(seconds)` | `2`..`60`, default 10: the time between two lightning strikes of the storm (it varies around this). |
| `weather.set_streaks(v)` | `0`..`100` (%), default 50. This is the share of the rebuilt streaks drawn along with the engine's particle rain: 50 is as-is, 100 is twice as strong, 0 leaves only the engine's rain. |
| `weather.set_splashes(bool)` | Default `true`. This is the addon's own switch: off stops the splashes made where the view meets the floor. South always makes them. The engine's particle rain still has its own splashes next to you. |
| `weather.get_state()` | A table holding the values above (`type`, `density`, `wind`, `colors`, `thunder`, `streaks`, `splashes`), plus what the game thread last reported: `effect` (the internal c_effects type), `active`, `faulted` (a guarded fault switched it off until the next map), `precip` (streak count), `particles` (emitter particles), `natives` (the client.dll functions for the particle systems were found), `hooks` (how many of the 5 hooks are installed). |

When a script that set a type is unloaded, it should call `weather.set_type(0)`. `examples/weather.lua` does this.

### Hooks (MinHook, installed in `hooks::initialize`)

| hook | index / target | runs | source of the index |
|---|---|---|---|
| `CHLClient::FrameStageNotify` | client vtable 36 | `think()` after the original at `FRAME_RENDER_START` (game thread) | south `clientdll.h` `FRAMESTAGENOTIFY = 36` (in use there) |
| `CHLClient::LevelInitPreEntity` | client vtable 5 | `reset()` before the original | south `clientdll.h` |
| `CHLClient::LevelShutdown` | client vtable 7 | `reset()` before the original | south `clientdll.h` |
| `IClientMode::DoPostScreenSpaceEffects` | client mode vtable 44 | `render(setup)` before the original (main thread, the same place south draws it) | south `clientmode.h` `DOPOSTSPACESCREENEFFECTS = 44` |
| `CParticleCollection::Simulate` | client.dll `E8 ? ? ? ? 8B 0E 83 C1 10`, rel32 | recolours the rain, splash and bolt collections after the original | south `hooks.cpp` (`ParticleCollectionSimulate`) |

The client mode is found the way south finds it: `CHLClient::HudProcessInput` (10) + 5 holds the address of `g_pClientMode`. The addon's `g_client_mode` is not used. Every hook target must lie inside client.dll. If something else has swapped the vtable, that hook is skipped and a `[weather]` line goes to the console.

Other indices are south's numbers, in use in south. They were not checked again in a disassembler for this port. South's own comment says the render-context and mesh slots were read from client.dll's `CClient_Precipitation::Render` (0x1059B4D0) and `CMeshBuilder` (0x1018A660 / 0x1018A330):
- `IVEngineClient`: GetScreenSize 5, GetViewAngles 18, IsInGame 26.
- `C_BaseEntity`: GetAbsOrigin 10, WorldSpaceCenter 78.
- `IEngineSound::EmitAmbientSound` 12.
- `IMaterialSystem`: FindMaterial 84, GetRenderContext 115.
- `IMaterial::IsErrorMaterial` 42.
- `IMatRenderContext`: Release 1, BeginRender 2, EndRender 3, Bind 9, MatrixMode 22, LoadMatrix 26, GetMatrix 32, LoadIdentity 33, GetDynamicMesh 62, user clip 96 / 97.
- `IMesh`: SetPrimitiveType 10, Draw 12, LockMesh 17, UnlockMesh 20.
- `IVEfx::CL_AllocDlight` 4.
- `CViewSetup`: fov 0xB0, origin 0xB8, angles 0xC4, aspect 0xE0.

The client.dll natives (FX_WaterRipple, PrecacheParticleSystem, CParticleProperty::Create, SetControlPoint, SetControlPointEntity, StopEmission, the watcher unlink) use south's signatures unchanged.

**Unload.** The engine effects keep pointers into the addon's memory. `ceffects::shutdown()` asks the game thread to stop them at its next frame (waiting up to 250 ms), then stops them itself if that did not happen, and then removes its hooks.

### Example: `examples/weather.lua`

South's weather options as a script menu: weather, density, wind, colours, the two colours, thunder, streaks, plus splashes. Each option is shown under south's conditions. The script also keeps the fog and ambient tint cvar options. It is copied to the scripts folder but not added to autoload.

## 1.4 additions: viewmodel / weapon chams

`chams.*` lets a script change how our own viewmodel and weapon models are drawn: the arms, hands and sleeves, the viewmodel weapon, the weapon models on us in third person, and dropped weapons. It ports the pass logic of south's `Chams::DrawETC`, `Chams::Pass` and `Chams::SetupMaterial`. The native side is `vm_chams.cpp` / `vm_chams.hpp`.

A script hands over a list of **layers** for each part. Natively, a hook on `IVModelRender::DrawModelExecute` then draws the model once per layer. For each layer it forces that layer's material, puts the colour on the render view, uses the alpha as the blend, and sets the layer's material vars. Afterwards it puts back the override, the colour (white) and the blend (1).

Lua never runs inside the draw. `chams.set` only copies plain data under a small mutex that is never held while drawing. Material creation is queued and runs on the game thread (`lua_api::paint_surface`) without the Lua lock, for the same reason as `materials.*` (see "Threading" in 1.2).

The build is clean. **Nothing here was tested in game.**

| call | what it does |
|---|---|
| `chams.material(name, vmt_text [, group])` | Returns an id. The material is made on the game thread: the text is written to `csgo\materials\<name>.vmt`, then `FindMaterial` runs, then `Refresh` if it is not an error material (south `create_vmt`: after a re-inject the material system would otherwise hand back the one loaded from the old text), and one reference is kept. `name` is 1..64 characters of `[A-Za-z0-9_]`; the text is at most 16 KB. Asking again with the same name returns the same id. If the text changed, it is written and refreshed again. |
| `chams.find(path [, group])` | Returns an id for an existing game material (`FindMaterial`, one reference kept), e.g. `"debug/debugambientcube", "Model textures"` or `"dev/glow_armsrace"`. |
| `chams.ready(id)` | `true` = ready, `false` = error or unknown id, `nil` = still queued. |
| `chams.set(part, layers)` | Replaces the layers of a part. `nil` or `{}` clears it. `part` is one of `chams.PARTS`: `"arms"`, `"hands"`, `"sleeves"`, `"weapon"`, `"attachment"`, `"dropped"`. At most 8 layers per part. |
| `chams.clear([part])` | Clears one part, or all of them. |
| `chams.status()` | `{ hooked, hook_module, draws, materials, active_parts, error }`. `hook_module` is the module the `DrawModelExecute` slot pointed into when the hook went in: `engine.dll`, or `family.dll` if family had swapped the slot first. |

**Layer fields** (all optional):

| field | |
|---|---|
| `material` | An id from `chams.material` / `chams.find`. `0` or missing means the model's own materials (no override). A layer whose material is not ready yet is skipped. |
| `color` | `{ r, g, b, a }`, 0..255, default white. rgb goes to `IVRenderView::SetColorModulation`, never to the material (south: modulating both squared the colour). `a / 255` goes to `SetBlend`. A layer with alpha 0 is not drawn (south `DrawETC`). |
| `ignorez` | Sets `$ignorez`, `$znearer` and `$nofog` together, as south's `z_flag` does. Every layer that has a material sets all three, on or off. |
| `wireframe` | `true` / `false` sets `MATERIAL_VAR_WIREFRAME`. If missing, the vmt's own setting is left alone. |
| `vars` | `{ { "$name", x }, { "$name", r, g, b }, ... }`, at most 8. Set on the material right before the draw (one number = `SetFloatValue`, three = `SetVecValue`). Lookups are cached per material and cleared on level change. |
| `scroll` | `{ rate, density, reverse }`: south's overlay scroll. `$basetexturetransform` gets a scale of `density` and a v translation of `fmod(realtime * rate * (reverse and -1 or 1), 1)`, computed per draw. |

**Parts** (south `DrawETC` names, matched on the lower-case model path):
- **Arms:** models whose path contains `arms`, `glove`, `handwrap` or `sleeve`, but not `w_models` / `w_glove` (the third-person gloves belong to the player model). South has one arms part; here it is split three ways:
  - `sleeves`: `sleeve`
  - `hands`: `glove`, `handwrap`, `bare_hands`, `v_bare`
  - `arms`: everything else, e.g. the old one-piece `*_arms_*` models
- `weapon`: `weapons/v_` or `/v_models/`
- `attachment` / `dropped`: `weapons/w_` or `w_defuser`. It is `attachment` when the entity's `m_hOwnerEntity` or `moveparent` is us, `dropped` when it has neither, and untouched when it belongs to someone else.
- Any model whose entity is another player is untouched.
- When a forced material is already set for a world model and it is **not** a skin's selective override (type 3), the draw belongs to someone else's pass (glow, shadow or depth writes, family's chams), and the model is left to it. Skinned weapons (selective) are drawn. Viewmodel parts are always drawn, as south does (`DrawETC` has no forced check).
- The game's forced state (studio render `+0x250`, 0x28 bytes) is saved before the passes. It is put back for layers with `material = 0`, which keeps the skin's composites on the model's own materials, and again after the last pass.

**Precedence with family.** The hook is a MinHook on whatever the slot points to, so ours runs outermost. For a part a script has set, our layers replace the model draw, and each layer calls the next `DrawModelExecute`. If family has its own hand or weapon chams on, it gets that call and may force its own material inside it, which can override ours. Turn family's hand and weapon chams off for the parts you set here.

**Queued rendering.** Like south, the vars are set on the shared material right before each pass. If two parts use the same material with different shine colours in the same frame, they can catch each other's values on the render thread. South has the same limitation.

**Unload.** When a script is unloaded or reloaded, the parts it set are cleared. Once no part is left, the game materials borrowed through `chams.find` are `Refresh`ed, so their flags, `$alpha` and `$envmaptint` go back to the vmt values. On addon unload the hook comes out, and the material references are released if that happens on the game thread.

### Vtable indices used (2018 csgo, x86)

| interface | index | source |
|---|---|---|
| `IVModelRender` | 21 DrawModelExecute | south `studiorender.h:423`, in use in south `hooks.cpp:557`; the addon's `IVModelRender.hpp` declares it 22nd |
| `IStudioRender` (`VStudioRender026`) | 33 ForcedMaterialOverride; forced state at `+0x250` (4 slots), type at `+0x260`, selective count at `+0x274` | south `studiorender.h:399` / `403-410`, in use in south `Chams::SetupMaterial`, read from 2018 studiorender.dll `sub_10052700` per south's note |
| `IVModelRender` (fallback only, if the studio render interface is not found) | 1 ForcedMaterialOverride, 2 IsForcedMaterialOverride | **not** used live in south: its call to 1 is commented out at `studiorender.h:429`. The index is inferred from the header order next to the 2 and 21 that south does use |
| `IVRenderView` | 4 SetBlend, 6 SetColorModulation | south `studiorender.h:441-442`; addon `IRenderView.hpp` |
| `IMaterial` | 11 FindVar, 12 / 13 Increment / DecrementReferenceCount, 29 SetMaterialVarFlag, 37 Refresh, 42 IsErrorMaterial | the 1.2 table above (anchored on south `remap.cpp`) |
| `IMaterialVar` | 4 SetFloatValue, 11 SetVecValue(x, y, z), 20 SetMatrixValue | 1.2 table; 20 = south `studiorender.h:103` (imaterialvar.h order) |

### Example: `examples/viewmodel_chams.lua`

This is south's material list and pass logic as a script, with a menu: a part selector, then for each part enable, material, colour, shine, through walls (hidden material and colour), invert passes, overlay, overlay colour, overlay shine, overlay speed and overlay density.
- **Material order:** `Chams::init`'s `m_materials` order, using south's vmt text unchanged under `fa_*` names.
- **Shine vars:** set per material as `SetupMaterial` does: metallic / rim / backlit / glossy `$envmaptint` (+ `$phongboost`), tinted `$selfillumtint`, skeet `$envmaptint` / `$envmapfresnel`, the trophy crystals' `$envmaptint` / `$phongtint` / `$phongboost` / `$alpha`.
- **Glow:** a flat pass, then `dev/glow_armsrace` in the shine colour (0..255 `$envmaptint`).
- **Overlay:** south's 15 overlay textures with south's scroll rates.
- **Left out:** south's materials that depend on textures south's C++ generates at init: smoke, chrome, aurora, astral glows 2 / 5 / 6, and the lightning overlay. The galaxy overlay uses south's own `dev/snowfield` fallback.

The layers are only pushed when a value changes. The script is copied to the scripts folder but not added to autoload.

## 1.5 additions: aimbot

`aimbot.*` reaches into family's own aimbot loop ( family.dll 13339, read in IDA 2026-12-13 ). **Nothing here was tested in game.**
The hooks go in the first time a script defines `aimbot.on_target` / `aimbot.on_aim` or calls `aimbot.set_player`; `api.hooks()` shows them as `SetupTargetRecords` and `AimbotApply`.
Both callbacks run on the game thread, inside family's aimbot, every tick, and they wait for the lua lock ( the paint / menu callbacks hold it while they draw ). Keep them short, and prefer `aimbot.set_player` from `paint`: family reads those settings without the lock and no lua runs inside the aimbot.

### Callbacks

| callback | when |
|---|---|
| `aimbot.on_target(t)` | Once per target per scan, in `Aimbot::find` ( 0x10016D47 ), before family builds and scans his records ( `Aimbot::SetupTargetRecords` 0x100092FC is hooked ). |
| `aimbot.on_aim(a)` | When family has picked a shot at a target and is about to aim / fire at it ( `Aimbot::apply` 0x10017BCE ). Usually once per tick; after `a:cancel()` family goes on to its next target and may call it again. |

`t` ( on_target ):

| field / method | |
|---|---|
| `t.index` | entity index |
| `t.min_damage` | family's minimum damage for him ( override damage already applied ) |
| `t.hitchance` | family's required hit chance this tick, 0..100 |
| `t:skip()` | family doesn't scan him this tick |
| `t:body_aim_only()` | no head points on any of his records ( family's own head gate: slot +0x20 = FLT_MAX ) |
| `t:no_limbs()` | no arms / legs / feet points |
| `t:set_min_damage(v)` | his minimum damage ( target +0x28, the value family's point checks compare with ) |
| `t:set_hitchance(v)` | required hit chance 0..100 while family scans him ( Aimbot +0x954, put back before the next target ) |

`a` ( on_aim ):

| field / method | |
|---|---|
| `a.index`, `a.hitbox`, `a.hitgroup`, `a.group` | target, hitbox, hitgroup, family's hitbox menu group ( 0 head .. 6 feet ) |
| `a.damage` | average damage of the hit chance rays that hit ( point +0x20 / +0x24, the larger ) |
| `a.hitchance` | the point's hit chance 0..100 ( +0x28 / +0x2C ) |
| `a.score` | family's point score ( +0x08, what find compares ) |
| `a.confidence` | record tier 0..5 ( higher = surer ) |
| `a.lag`, `a.sim_time` | the record's choke and simulation time |
| `a.pos` | world aim position `{ x, y, z }` ( +0x48 ) |
| `a.angles` | view angles family will aim with, before recoil / spread compensation ( +0x54 ) |
| `a:cancel()` | no aim and no shot at him this time. Family goes on to its next target this tick ( unless you hold attack yourself ). |
| `a:set_aim(x, y, z)` | a world position: writes it and the view angles to it from family's shoot position ( 0x10125A48 ). Hit chance and damage were checked at family's point, not yours. |

`t` and `a` are only valid inside their callback.

### Functions

| call | |
|---|---|
| `aimbot.set_player(idx, { skip, body_aim, no_limbs, min_damage, hitchance })` | kept until cleared, applied before `on_target` ( which can still change it ) |
| `aimbot.clear_player([idx])` | one player, or everyone. Everything is cleared when the last script unloads. |
| `aimbot.get_player(idx)` | the table set above |
| `aimbot.target()` | entity index family aimed at last, -1 = none |
| `aimbot.hitchance()` | family's required hit chance this tick, 0..100 |
| `aimbot.stats()` | `{ targets, aims }` hook call counts |

Not reachable from here: family's point placement, hit chance math, prediction and record choice. Those stay family's.

`examples\aim_helper.lua` uses `aimbot.set_player` from `paint` for per-player lethal body aim.

## 1.6 additions

Nothing in 1.6 has been tested in game yet. Addresses are family.dll 13339 ( IDA base 0x10000000 ), read in IDA on 2026-12-16. "verified" = read in the disassembly; "unverified" = assumed.

### setup_command ( CreateMove )

```lua
client.set_event_callback("setup_command", function(cmd)
    if cmd.choked_commands == 0 then cmd.yaw = cmd.yaw + 180 end
end)
```

Called on the game thread once per command, **after** family's own CreateMove ( aimbot, anti-aim, fake lag ) has finished writing the cmd and before the engine's `CL_Move` sends or chokes it. Order: the addon's `hk_createmove` calls family's `Hooks::CreateMove` ( 0x100795BD ), then the addon's own move tweak ( `desync_move_yaw` ), then the scripts. Not called for commands with `command_number == 0`. Nothing is locked or called while no script registered `setup_command`.

| field | access | |
|---|---|---|
| `cmd.viewangles` | read / write | `{ x, y, z }` ( also `[1] [2] [3]` ). Write a table with any of `x y z` / `1 2 3`. |
| `cmd.pitch`, `cmd.yaw` | read / write | shortcuts for `viewangles.x` / `.y` |
| `cmd.buttons` | read / write | `IN_*` bit field |
| `cmd.forwardmove`, `cmd.sidemove` | read / write | |
| `cmd.upmove` | read | |
| `cmd.tick_count`, `cmd.command_number` | read / write | changing `command_number` breaks the command ring; you rarely want it |
| `cmd.send_packet` | read / write | `true` = this command goes out now, `false` = it's choked |
| `cmd.send_packet_valid` | read | `false` when the send packet pointer family left was not on this thread's stack: writes to `send_packet` are then ignored |
| `cmd.choked_commands` | read | commands choked before this one ( clientstate `m_nChokedCommands` ) |

`cmd` is only valid inside the callback ( using it later raises "cmd used outside its setup_command callback" ). Several scripts each get the same cmd in load order, the last writer wins.

After the callbacks, only when a script changed the angles or the moves:
- non-finite numbers are put back to what family wrote ( writing NaN / inf already raises an error ),
- **movement correction**: when the yaw changed and no script wrote `forwardmove` / `sidemove`, the moves are rotated so the player keeps walking the same world direction ( a script that writes the moves itself gets them as written ),
- pitch is normalised and clamped to -89..89, yaw normalised to -180..180, roll set to 0, `forwardmove` / `sidemove` clamped to -450..450.
`send_packet = false` is refused ( the packet is sent ) once 14 commands are already choked.

Family's internal state is not told about your changes: family decided its fake / real and its local animation from the send packet value it wrote; overriding `send_packet` or the yaw can make family's own local model / indicators disagree with what was sent.

Addresses:
| what | where | |
|---|---|---|
| send packet | `*(bool**)(family + 0x125E00)`: family's `Hooks::CreateMove` stores `&bSendPacket` ( CL_Move's local, caller ebp - 0x1C ) there at 0x1007963B, only when `command_number != 0` | verified |
| nobody in family reads it after CreateMove | all readers of 0x10125E00 ( sub_1005F20C, sub_10064D9D, sub_10061F2D, sub_100752C8, Aimbot::apply, Shots::OnShotFire ) are only reached from sub_1003111E ( directly or via Aimbot::think -> find -> apply ), whose only caller is sub_10033120 inside family's CreateMove | verified ( xref chains ) |
| choked commands | clientstate + 0x4CB0: family asserts `g_csgo.m_cl->m_choked_commands > 0` on that field at 0x100840F6 | verified |
| family's current cmd | `*(CUserCmd**)(family + 0x125E48)`, `+4` = command_number ( compared with clientstate + 0x4CAC at 0x100840C5 ) | verified |
| that the engine reads the byte after ClientMode::CreateMove | standard CL_Move behaviour | unverified in this IDB ( engine.dll is not loaded in it ) |

### entity.local_animstate()

`entity.local_animstate()` returns the local player's `CCSGOPlayerAnimState` as a table with **the same fields as `ctx:animstate()`** ( same reader, same `address` ), or `nil` when there is no local player / animstate. `foot_yaw` is the real foot yaw ( animstate +0x80 ) of the local model the game animates. Added fields:

| field | |
|---|---|
| `lby` | the local player's `m_flLowerBodyYawTarget` netvar ( family's local lby predictor writes it, the server overwrites it ) |
| `lby_target` | family's predicted lby for its current command |
| `lby_next_update` | family's predicted time ( curtime based ) of the next lby update. Missing when family has none yet. |
| `lby_timer` | `lby_next_update - globals.curtime`. `curtime` is the frame's time in `paint` and the predicted time inside `setup_command`, so the timer differs slightly between them. |
| `command_number` | the command family's entry belongs to |

The lby timer is **family's own**, not computed by the addon: `Hooks::SetupMovement` ( 0x10085342 ) calls the local lby predictor sub_10082B0A ( verified ). Its per-command ring is `family + 0x125F28 + ( command_number % 150 ) * 0x790` ( `imul esi, edx, 790h` at 0x10082B4F; the same ring sub_1007821D uses ), `command_number` from family's current cmd ( `*(family + 0x125E48) + 4` ). Entry `+0x6B0` = lby target, `+0x6B4` = next update time. Moving ( animstate speed +0xEC above a threshold ): next = curtime + 0.22 ( 0x10082B9F ). Standing: once curtime passes it and the yaw moved far enough, next = curtime + 1.1 ( 0x10082C38 ). All verified in the disassembly; the field names are ours. Unverified: whether, inside `setup_command`, family's entry for the current command is already written ( SetupMovement may run for it later ), so there it can still hold the previous command's value.

### ctx:skip()

In the resolver callbacks ( `on_stand / on_walk / on_air`, `pre_*`, `pre_anim / post_anim` ): `ctx:skip()` ( or `ctx:skip(false)` to undo ) makes family never target that record: no scan slot, so no points, no backtrack to it, and no lerp record built from it. Returns `true` when marked. `ctx.skipped` reads the mark. The rest of the player's records are scanned as usual; `aimbot.set_player(idx, { skip = true })` is still the way to drop a whole player.

How: family turns records into scan slots in one function, `sub_10011A74` ( AddRecordSlot, thiscall( aimbot, target, rec ) retn 8, prologue `55 8B EC 83 EC 58 56 8B 75 0C` ), hooked with MinHook on the first `ctx:skip`. For a marked record the hook returns 1 without adding a slot. Family has the same result natively: at 0x10011A96 it returns 1 without a slot when `rec+0x04 > 0` ( verified; what `rec+0x04` means was not identified ). Family's slot principle flags ( +0x18, the `foundPrinciple` / `!j.principle` asserts in SetupTargetRecords 0x10009498 / 0x1000950C ) are assigned by sub_1000F231 at the end of BuildRecordList over the slots that exist then ( writes at 0x1000F677 / 0x1000F70C; sub_1000A7EB creates slots with the flag 0 ), and an empty list passes both checks, so a skipped record leaves family a slot list it can also build on its own ( verified by reading, not tested ). Returning 0 would drop the whole target ( every caller in `Aimbot::BuildRecordList` 0x10011E05 then fails ), so that is never done. Callers ( all in BuildRecordList, only reached from `Aimbot::find` on the game thread ): 0x10011E6D ( the prebuilt record of resolve mode 2 ), 0x10012251 / 0x10012305 ( history records, after LagRecord::valid 0x1001C99B ), 0x10012824 ( the lerp record ). The lerp record is a pool copy ( memcpy at 0x100125A2 ) between `[ebp-0x10]` and `[ebp-0x14]` of BuildRecordList's frame; the hook reads both and skips the lerp when either is marked. All verified in the disassembly.

Marks are kept per player by **simulation time** ( rec+0x24 ), not by pointer, so recycled record memory doesn't inherit a mark. Unverified: whether the mode 2 prebuilt record ( target+0x10, built by sub_1006A9AA ) carries the simulation time of the record the callback saw; if it does it is skipped too, if not it is not. Marks older or newer than 2 s of curtime are dropped, and all are cleared on map change, player disconnect and when the last script unloads. Not tested in game: whether some later family step expects a slot for a record it handed in ( the same "no slot" result happens natively, so it should not ).

### family.set on combos

`family.set(key, value)` on a combo accepts a 1 based number ( as before ) or the item name as a string, compared case-insensitive with surrounding spaces ignored: `family.set("anti-aim/lag_mode3", "max")`. An unknown name returns `false` and leaves the option alone. A numeric string is a name: `"2"` only matches an item called `2`. The same works for `lua:<script>:<n>` keys of script combos.
