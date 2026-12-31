export type Language = 'de' | 'en';

const STORAGE_KEY = 'surfsk8.lang';

const EN_TRANSLATIONS = {
  // App & Loader
  'app.title': 'SRFSK8 — 3D Surfskate Game',
  'loader.text': 'Loading SRFSK8 Game',

  // Common
  'common.close': 'CLOSE',
  'common.done': 'DONE',
  'common.save': '🏆 SAVE',

  // Landing Top Utility Nav
  'nav.leaderboard': 'TOP SCORES',
  'nav.leaderboardTitle': 'Global Top Scores / Leaderboard',
  'nav.soundTitle': 'Toggle Sound / Music [M]',
  'nav.soundOn': 'SOUND: ON',
  'nav.soundOff': 'SOUND: OFF',
  'nav.qualityTitle': 'Toggle Graphics Quality [Q]',
  'nav.qualityLabel': 'QUALITY: {label}',
  'nav.fullscreenTitle': 'Toggle Fullscreen',
  'nav.fullscreen': 'FULLSCREEN',
  'nav.exitFullscreen': 'EXIT FULLSCREEN',
  'nav.help': 'CONTROLS',
  'nav.helpTitle': 'Controls & Help',
  'nav.terms': 'IMPRESSUM / PRIVACY',
  'nav.termsTitle': 'Impressum & Privacy Policy',
  'nav.langTitle': 'Switch Language: Deutsch / English',
  'nav.settings': 'SETTINGS',
  'nav.settingsTitle': 'Settings & Menu',
  'nav.settingsMenuTitle': 'SETTINGS & PREFERENCES',
  'nav.soundMenuLabel': 'Sound & Music',
  'nav.qualityMenuLabel': 'Graphics',
  'nav.fullscreenMenuLabel': 'Fullscreen',
  'nav.langMenuLabel': 'Language',
  'nav.tutorialMenuLabel': 'Tutorial',
  'nav.tutorialTitle': 'Start Interactive Tutorial',
  'nav.termsMenuLabel': 'Legal & Privacy',
  'nav.stateOn': 'ON',
  'nav.stateOff': 'OFF',

  // Landing Setup & Mode
  'landing.setup': 'SETUP',
  'landing.skater': 'SKATER',
  'landing.skatepark': 'SKATEPARK',
  'landing.board': 'BOARD',
  'landing.trucks': 'TRUCKS',
  'truck.smooth': 'Smooth',
  'truck.smoothHint': 'Turns slower, wide arcs',
  'truck.balanced': 'Balanced',
  'truck.balancedHint': 'Neutral, all-round feel',
  'truck.snappy': 'Snappy',
  'truck.snappyHint': 'Turns quicker, tight arcs',
  'landing.moreToCome': 'MORE TO COME!',
  'landing.noticePark':
    'Tell us on <a href="https://www.instagram.com/surfskate_munich/" target="_blank" rel="noopener noreferrer">@surfskate_munich</a> which <strong>skatepark</strong> you want to see next!',
  'landing.noticeBoard':
    'Tell us on <a href="https://www.instagram.com/surfskate_munich/" target="_blank" rel="noopener noreferrer">@surfskate_munich</a> which <strong>board</strong> you want to see next!',
  'landing.showPhoto': 'Show photo',
  'landing.showBoard': 'Show board icon',
  'landing.riderLabel': '🏷️ RIDER',
  'landing.riderPlaceholder': 'Rider Name',
  'landing.gameMode': 'GAME MODE',
  'landing.modeJam': '2-MIN JAM',
  'landing.modeFlowCup': 'FLOW CUP',
  'landing.modeZen': 'FREE SURF',
  'landing.dropIn': 'DROP IN',
  'landing.pressEnter': 'ENTER',
  'landing.challenges': 'CHALLENGES',
  'landing.missionsCount': '{done}/{total} DONE',

  // Game Mode Descriptions
  'mode.jamDesc': '⏱️ 120s Highscore Hunt — Carve hot-spots, land tricks & collect pretzels.',
  'mode.jamDescPacifica': '⏱️ 120s Highscore Hunt — Carve hot-spots, land tricks & collect tacos.',
  'mode.flowCupDesc': '🌊 Follow the Flow — Carve through gates, keep momentum & lock lines.',
  'mode.zenDesc': '🌅 Endless Free Surf — No timer, no stress: cruise the bowl & carve sunset lines.',

  // Leaderboard Modal
  'lb.badge': 'GLOBAL TOP 15 HIGHSCORES',
  'lb.title': '🏆 TOP SCORES',
  'lb.sourceGlobal': 'GLOBAL LIVE',
  'lb.sourceLocal': 'LOCAL PREVIEW',
  'lb.tabAll': '🌍 ALL PARKS',
  'lb.tabWiesengrund': '🌲 IM WIESENGRUND',
  'lb.tabAirport': '✈️ AIRPORT PARK',
  'lb.tabPacifica': '🌴 PACIFICA BOWL',
  'lb.tabDogtown': '📼 DOGTOWN BACKYARD',
  'lb.tabFarol': '⚓ FAROL GIGANTE',
  'lb.loading': '⏳ Loading leaderboard...',
  'lb.empty': '🏄 No scores yet — start a 2-min session and claim #1!',
  'lb.youTag': 'YOU',
  'lb.footerHint': 'Each rider keeps their personal best score.',

  // Mobile Portrait Rotate Hint (Issue #40)
  'mobile.rotateHint': 'Rotate phone horizontally for the best game experience',

  // Help & Controls Modal
  'help.badge': 'HOW TO PLAY',
  'help.title': 'CONTROLS & BOWL GUIDE',
  'help.tabMobile': '📱 Touch Controls',
  'help.tabKeyboard': '⌨️ PC Keyboard',
  'help.mobileSectionTitle': '📱 SMARTPHONE / TOUCH CONTROLS',
  'help.mobCarve': '<strong>Carve &amp; Bowl Walls:</strong> Carve the bowl walls &amp; build momentum',
  'help.mobPump': '<strong>Gain Speed:</strong> Push off from standstill &amp; pump in transitions',
  'help.mobBrake': '<strong>Slow Down:</strong> Control your line &amp; scrub speed',
  'help.mobOllie': '<strong>Pop Airs:</strong> Pop off the lip for airs (hold in mid-air for Indy Grab)',
  'help.mobTrick':
    '<strong>Smart Surf Trick:</strong> Context-aware Bert Slide, Layback, Lip Snap &amp; 360 based on your carve or lip',
  'help.mobCompress': '<strong>Compression:</strong> Crouch low before transitions for speed, release for airs',
  'help.kbSectionTitle': '⌨️ PC KEYBOARD CONTROLS',
  'help.kbCarveKey': '← / → or A / D',
  'help.kbCarve':
    '<strong>Carve &amp; Pump:</strong> Carve rhythmically left ↔ right to build top speed without holding ↑/W',
  'help.kbPushKey': '↑ or W',
  'help.kbPush': '<strong>Push-Off:</strong> Push off from a standstill &amp; build initial speed',
  'help.kbBrakeKey': 'ALT',
  'help.kbBrake': '<strong>Brake / Stop:</strong> Slow down &amp; stop cleanly',
  'help.kbCompressKey': '↓ / SHIFT or S / SHIFT',
  'help.kbCompress': '<strong>Compress / Wall-Pump:</strong> Crouch into transitions &amp; bowl walls for speed',
  'help.kbOllie': '<strong>Ollie &amp; Grab:</strong> Pop off the coping lip / hold in air for Indy Grab',
  'help.kbTricksKey': 'C (or Q/W/A/S)',
  'help.kbTricks':
    '<strong>Smart Surf Trick [C]:</strong> Auto-triggers Snap, Bert Slide, Layback or FS 360 from your carve! (Direct: Q/W/A/S or O/P/K/L)',
  'help.kbCam': '<strong>Camera:</strong> Follow Cam, Filmer Cam, or 3D Orbit Inspect',
  'help.proTip':
    '💡 <strong>PRO TIP:</strong> Pump left ↔ right in rhythm to build top speed, press <strong>[C]</strong> mid-carve for instant Bert Slides &amp; Lip Snaps, and hit COMPRESS + OLLIE on bowl walls!',
  'help.tutorialBtn': '🎓 Tutorial',
  'help.okBtn': "GOT IT — LET'S RIDE",

  // Interactive Live Learn-by-Doing Tutorial (#tutorial-hud)
  'tutorial.skip': 'Skip',
  'tutorial.stepCounter': '{step}/{total}',
  'tutorial.doneBadge': '✓ NICE!',

  'tutorial.s1.promptDesktop': 'PUSH FORWARD {key}',
  'tutorial.s1.promptTouch': 'TAP {pill}',
  'tutorial.s1.hint': 'Hold to push off & roll',

  'tutorial.s2.promptDesktop': 'CARVE LEFT & RIGHT {keys}',
  'tutorial.s2.promptTouch': 'CARVE {keys}',
  'tutorial.s2.hint': 'Lean both ways {left} {right}',

  'tutorial.s3.promptDesktop': 'PUMP FOR SPEED {keys}',
  'tutorial.s3.promptTouch': 'PUMP IN RHYTHM: {carve} OR {compress}',
  'tutorial.s3.hintDesktop': 'Carve left ↔ right with the beat (or hold {compress} on walls) — climb 10 → 16+ km/h',
  'tutorial.s3.hintTouch': 'Carve ◀ ↔ ▶ in rhythm (or COMPRESS on walls) to climb 10 → 16+ km/h!',

  'tutorial.s4.promptDesktop': 'CARVE HARD + PRESS {keys}',
  'tutorial.s4.promptTouch': 'CARVE + TAP {pill}',
  'tutorial.s4.hint': 'Carve deep & press [C] for a Bert Slide or Layback!',
  'tutorial.s4.hintTouch': 'Carve deep & tap TRICK for a Bert Slide or Layback!',
  'tutorial.s4.hintHold': 'Keep holding until trick lands!',
  'tutorial.s4.hintFaster': 'Pump a bit faster & carve, then press [C] / TRICK!',

  'tutorial.s5.promptDesktop': 'POP AN OLLIE {key}',
  'tutorial.s5.promptTouch': 'TAP {pill}',
  'tutorial.s5.hint': 'Jump into the air — flat or off a bowl wall!',

  'tutorial.completeTitle': '🤙 READY TO SHRED!',
  'tutorial.completeHint': 'Timer active — go chase that Highscore!',

  // Terms & Impressum Modal
  'terms.badge': 'LEGAL, IMPRESSUM & PRIVACY',
  'terms.title': 'SRFSK8 MUNICH — IMPRESSUM, PRIVACY & TERMS',
  'terms.okBtn': 'GOT IT & CLOSE',

  // Flow Line Export Modal
  'flowModal.badge': 'DEV MODE • WAYPOINTS RECORDER',
  'flowModal.title': '🌊 FLOW LINE EXPORT',
  'flowModal.titleCount': '🌊 FLOW LINE EXPORT ({count} PTS)',
  'flowModal.desc':
    'Your custom Flow Line was recorded live in the skatepark! Copy this snippet to chat or directly into <code class="flowline-code">FlowLineChallenge.WAYPOINTS_2D</code>:',
  'flowModal.copyBtn': '📋 COPY WAYPOINTS',
  'flowModal.copiedBtn': 'COPIED TO CLIPBOARD! ✓',
  'flowModal.testBtn': '▶ TEST RECORDED LINE',

  // Session Summary Modal
  'summary.kicker': '2-MINUTE SESSION COMPLETE',
  'summary.newHighScore': '★ NEW HIGH SCORE!',
  'summary.finalScore': 'FINAL SCORE',
  'summary.bestCombo': 'BEST LINE COMBO',
  'summary.pretzels': 'PRETZELS',
  'summary.tacos': 'TACOS',
  'summary.tapes': 'TAPES',
  'summary.fins': 'FINS',
  'summary.challengesTitle': 'SURF CHALLENGES',
  'summary.lbTitle': '🏆 GLOBAL HIGHSCORE',
  'summary.riderPlaceholder': 'Rider Name (min. 2 chars)',
  'summary.saveBtn': '🏆 SAVE',
  'summary.retryBtn': '↻ SKATE AGAIN (SPACE)',
  'summary.garageBtn': '🏠 BACK TO GARAGE',
  'summary.missionComplete': 'COMPLETE!',
  'summary.lbEnterName': 'Enter rider name & click SAVE for the leaderboard!',
  'summary.lbNeedScore': 'Score > 0 required for the leaderboard.',
  'summary.lbNameMinError': 'Please enter at least 2 characters (letters/numbers).',
  'summary.lbScoreMinError': 'Score must be greater than 0.',
  'summary.lbSaving': '⏳ Saving score...',
  'summary.lbSaveFailed': 'Save failed.',
  'summary.lbRank': 'Rank #{rank}',
  'summary.lbSaved': 'Saved',
  'summary.lbNewBest': ' • ★ NEW PERSONAL BEST!',
  'summary.lbLocalTag': ' (Local Preview)',
  'summary.lbBestLine': '✅ {rankText} • Best: {bestText}{newBestTag}{sourceTag}',
  'summary.lbEmpty': 'No park scores yet — claim #1!',

  // LeaderboardService errors
  'lbErr.nameMin': 'Rider name must be at least 2 characters long.',
  'lbErr.scoreRange': 'Score must be between 1 and 500,000.',
  'lbErr.invalidInput': 'Invalid input.',

  // In-Game HUD
  'hud.session': 'Session',
  'hud.freeSurf': 'Free Surf',
  'hud.zenTimer': '∞ ZEN SURF',
  'hud.overtime': '🔥 OVERTIME!',
  'hud.keepCombo': 'Keep Combo Alive!',
  'hud.score': 'Score',
  'hud.bestLine': 'Best Line',
  'hud.pretzels': 'Pretzels',
  'hud.pretzelTitle': 'Munich Pretzels (+50 pts each, +500 all)',
  'hud.tacos': 'Tacos',
  'hud.tacoTitle': 'California Street Tacos (+50 pts each, +500 all)',
  'hud.tapes': 'Tapes',
  'hud.tapeTitle': '1970s Retro Mixtape Cassettes (+50 pts each, +500 all)',
  'hud.fins': 'Fins',
  'hud.finTitle': 'Farol Gigante Big-Wave Surf Fins (+50 pts each, +500 all)',
  'hud.challenges': 'CHALLENGES',
  'hud.garage': 'Garage',
  'hud.garageTitle': 'Back to Garage / Landing Page [ESC]',
  'hud.flow': 'Flow',
  'hud.surfZone': '🔥 SURF-ZONE 1.5X',
  'hud.lean': 'Lean',
  'hud.perfectPump': 'PERFECT PUMP',
  'hud.pumpSurgeRail': '⚡ PUMP!',
  'hud.pumpSurgeWall': '⚡ WALL PUMP!',
  'hud.wallCueCompressDesktop': '⬇ COMPRESS [{key}]',
  'hud.wallCueCompressTouch': '⬇ COMPRESS',
  'hud.wallCueExtendDesktop': '⬆ EXTEND! RELEASE',
  'hud.wallCueExtendTouch': '⬆ RELEASE!',
  'hud.ctxTrickBertDesktop': '[C] BERT SLIDE',
  'hud.ctxTrickBertTouch': 'TRICK → BERT SLIDE',
  'hud.ctxTrickLaybackDesktop': '[C] LAYBACK',
  'hud.ctxTrickLaybackTouch': 'TRICK → LAYBACK',
  'hud.ctxTrickSnapDesktop': '[C] LIP SNAP!',
  'hud.ctxTrickSnapTouch': 'TRICK → LIP SNAP!',
  'hud.ctxTrickReverseDesktop': '[C] FS 360!',
  'hud.ctxTrickReverseTouch': 'TRICK → FS 360!',
  'hud.hotSpotInside': '🔥 2X HOT SPOT ACTIVE • {spot} ({sec}s)',
  'hud.hotSpotOutside': '🔥 HOT SPOT: {spot} (2X SCORE — {sec}s)',
  'hud.hotSpotToast': '🔥 HOT SPOT: {spot} (2X SCORE — {sec}s)!',
  'hud.missionCompleteToast': '🎯 MISSION COMPLETE: {title}!',
  'hud.rankUpToast': '👑 RANK UP: {rank}!',
  'hud.rankUpBanner': 'RANK UP: {title}!',
  'hud.flowCupBanner': '🌊 FLOW CUP — FOLLOW THE LINE!',
  'hud.autoQualityBanner': 'AUTO QUALITY: {quality}',
  'hud.surfChallengesRank': 'Surf-Challenges • {rank}',

  // HUD Snap / Indy / Coach Hints
  'hud.indyHold': 'INDY GRAB — HOLD SPACE',
  'hud.indyTweak': 'TWEAK THE INDY!',
  'hud.snapReady': 'SNAP READY — press {key}',
  'hud.snapTooSlow': 'Too slow to snap',
  'hud.snapTooFast': 'Too fast to snap',
  'hud.wipeoutPrefix': 'WIPEOUT: {reason}',
  'hud.wipeoutFallback': 'Land aligned with travel direction!',
  'hud.pushTouch': 'Tap ▲ PUMP to push off',
  'hud.pushKey': 'Press {key} once to push off',

  // Physics / Controller Hints & Bail Reasons
  'ctrl.coachAligned': 'Aligned landings: point your board in travel direction!',
  'ctrl.coachPumpNow': 'Now PUMP: alternate ← → in rhythm to gain speed',
  'ctrl.coachPumpCruise': 'At cruise speed — PUMP: alternate ← → in rhythm (≈ 1 left-right cycle per second)',
  'ctrl.coachTooSlowPush': 'Too slow to pump — press ↑ once to push off',
  'ctrl.coachTooHectic': 'Too hectic! Slow down your ← → rhythm',
  'ctrl.coachFasterRhythm': 'Faster rhythm: switch ← → about twice per second',
  'ctrl.bailGrab': 'LET GO OF GRAB BEFORE IMPACT!',
  'ctrl.bailBackwards': 'LANDED BACKWARDS!',
  'ctrl.bailNotAligned': 'NOT ALIGNED WITH TRAVEL!',
  'ctrl.snapTopOfWall': 'SNAP: get to the top of a wall!',
  'ctrl.snapFeedbackSlow': 'TOO SLOW!',
  'ctrl.snapFeedbackFast': 'TOO FAST!',

  // HUD Dock (Tricks, Riding, Options)
  'dock.toggleTitle': 'Show / hide tricks & options [H]',
  'dock.toggleLabel': 'Tricks & Options',
  'dock.tricksTitle': 'Tricks',
  'dock.ridingTitle': 'Riding',
  'dock.optionsTitle': 'Options',
  'dock.trickSmart': 'auto-picks Snap, Bert, Layback or 360',
  'dock.trickSnap': 'top of a wall, right speed',
  'dock.trickLayback': 'hold in a fast, deep turn',
  'dock.trickBert': 'hold while leaning into a turn',
  'dock.trickReverse': 'while carving → with speed',
  'dock.trickIndy': 'ollie off a wall, hold in air',
  'dock.mobOllie': 'pop off the lip / airs',
  'dock.mobIndy': 'hold in mid-air',
  'dock.mobTrick': 'air spin & coping snap',
  'dock.mobBert': 'hold while carving a turn',
  'dock.mobLip': 'on the bowl coping',
  'dock.mobCompress': 'crouch before transition',
  'dock.kbPush': 'one push-off from a standstill',
  'dock.kbCarve': 'carve in rhythm to pump & build top speed',
  'dock.kbBrake': 'brake &amp; slow down',
  'dock.kbCompress': 'compress / crouch in transitions &amp; walls',
  'dock.kbOllie': 'ollie',
  'dock.kbCam': 'camera positions & 3D orbit',
  'dock.kbSwitchWasd': 'switch to WASD driving',
  'dock.kbSwitchArrows': 'switch to Arrow Keys driving',
  'dock.kbMusic': 'mute music / <span class="key">N</span> next song',
  'dock.mobRideCarve': 'carve — surf the bowl walls',
  'dock.mobRidePump': 'push off &amp; pump for speed',
  'dock.mobRideBrake': 'brake &amp; control speed',
  'dock.mobRideOllie': 'pop off the lip / airs',
  'dock.mobRideTrick': 'Snap, Bert, Layback &amp; 360',
  'dock.mobRideCompress': 'crouch before transition',
  'dock.ctrlArrows': '🎮 Controls: Arrow Keys [Tab]',
  'dock.ctrlWasd': '🎮 Controls: WASD [Tab]',
  'dock.aspectReel': '📱 9:16 IG Reel Mode [R]',
  'dock.aspectDesktop': '🖥️ 16:9 Desktop [R]',
  'dock.atmosphereNight': '🌙 Floodlit Munich Night',
  'dock.atmosphereGolden': '☀️ Golden Hour Sunset',
  'dock.camFollow': '🎥 Follow Cam [1]',
  'dock.camFilmer': '📹 Filmer Cam [2]',
  'dock.camMural': '🌴 Palm Mural Cam [3]',
  'dock.camOrbit': '🔍 3D Orbit Inspect [4 / O]',
  'dock.truckSmooth': '🛹 Truck: Smooth [T]',
  'dock.truckBalanced': '🛹 Truck: Balanced [T]',
  'dock.truckSnappy': '🛹 Truck: Snappy [T]',
  'dock.autoShredOn': '🤖 Auto-Shred: ON [J]',
  'dock.manualControl': '🎮 Manual Control [J]',
  'dock.musicTrack': '🎵 Track {track} [M] [N]',
  'dock.musicOff': '🔇 Music: OFF [M]',
  'dock.qualityAuto': '⚡ Quality: AUTO ({eff}) [U]',
  'dock.qualityHigh': '⚡ Quality: HIGH [U]',
  'dock.qualityMedium': '⚡ Quality: MEDIUM [U]',
  'dock.qualityLow': '⚡ Quality: PERFORMANCE [U]',
  'dock.touchOn': '📱 Touch Controls: ON',
  'dock.touchOff': '📱 Touch Controls: OFF',
  'dock.fullscreen': 'Fullscreen',
  'dock.exitFullscreen': 'Exit Fullscreen',
  'dock.respawn': '↺ Respawn [X]',
  'dock.garage': '🏠 Garage Selector [ESC]',
  'dock.recFlowLine': '🔴 Rec Flow Line',

  // Dev Flow Recorder HUD
  'rec.pillActive': '🔴 REC: {pts} PTS — [L] FINISH',
  'rec.pillSaved': '📋 LINE: {pts} PTS — [{key}] REC NEW',
  'rec.pillIdle': '🔴 REC FLOW LINE [{key}]',
  'rec.btnStop': '⏹ STOP [L]',
  'rec.btnStart': '🔴 REC LINE [{key}]',
  'rec.hintRecording': '🔴 REC FLOW LINE: {pts} pts — Press [L] to finish & export',
  'rec.bannerStart': '🔴 REC FLOW LINE — SKATE & PRESS [L] TO FINISH',
  'rec.hintStart': '🔴 RECORDING FLOW LINE (1 pt) — Press [L] to stop',
  'rec.bannerSaved': 'FLOW LINE SAVED: {pts} PTS!',
  'rec.hintSaved': 'FLOW LINE READY — Enter Start Gate to test line',
  'rec.bannerCancelled': 'REC CANCELLED (NEED >= 3 PTS)',
  'rec.bannerTestReady': 'READY TO TEST — RIDE TO START GATE!',
  'rec.hintTestReady': '🌊 ENTER START GATE TO BEGIN CHALLENGE',

  // Flow Line Challenge
  'flow.finishGate': '🏁 FINISH GATE',
  'flow.finishBonus': '+{pts} FLOW BONUS',
  'flow.pbStart': 'PB: {pb}s • SKATE IN TO START',
  'flow.parkChanged': 'PARK CHANGED',
  'flow.lost': 'FLOW LINE LOST!',
  'flow.tooFar': 'FLOW LINE ENDED — TOO FAR!',
  'flow.newRecord': '🏆 NEW RECORD! {time}s (+{pts} PTS)',
  'flow.complete': 'FLOW LINE COMPLETE! {time}s (+{pts} PTS)',

  // Pretzel & Taco Collectibles
  'pretzel.allBonus': '🥨 ALL PRETZELS! +500 BONUS!',
  'pretzel.single': '🥨 PRETZEL! +50 ({count}/{total})',
  'taco.allBonus': '🌮 ALL 5 TACOS! +500 BONUS!',
  'taco.single': '🌮 TACO! +50 ({count}/{total})',
  'tape.allBonus': '📼 ALL 5 TAPES! +500 BONUS!',
  'tape.single': '📼 MIXTAPE! +50 ({count}/{total})',
  'fin.allBonus': '🌊 ALL 5 FAROL GIGANTE FINS! +500 BONUS!',
  'fin.single': '🌊 SURF FIN! +50 ({count}/{total})',

  // Medals
  'medal.bronze': 'BRONZE MEDAL',
  'medal.silver': 'SILVER MEDAL',
  'medal.gold': 'GOLD MEDAL',
  'medal.sick': 'SICK SCORE LEGEND',
  'medal.none': 'SESSION COMPLETE',
  'medal.bronzeShort': 'BRONZE',
  'medal.silverShort': 'SILVER',
  'medal.goldShort': 'GOLD',
  'medal.sickShort': 'SICK SCORE',

  // Near-Miss Hints
  'nearmiss.medalClose':
    '🔥 ALMOST {medalShort}! Only {pts} pts away from {icon} {medalLabel}! Run it back!',
  'nearmiss.missionHalf':
    '⚡ SO CLOSE: Only {rem}{unit} left for your mission "{mission}"!',
  'nearmiss.nextGoal':
    '🎯 NEXT GOAL: {pts} pts to reach {icon} {medalLabel} ({threshold} PTS)!',
  'nearmiss.sickLegend':
    '👑 SICK SCORE LEGEND! You completely owned the park — can you beat your own record?',

  // Missions (Title & ShortTitle)
  'mission.l1_carves_snaps.title': 'Land 3 Carves or Snaps in one session',
  'mission.l1_carves_snaps.short': 'Land 3 Carves / Snaps',
  'mission.l1_pretzels_3.title': 'Collect 3 Pretzels in the park',
  'mission.l1_pretzels_3.short': 'Collect 3 Pretzels',
  'mission.l1_tacos_3.title': 'Collect 3 Tacos in the park',
  'mission.l1_tacos_3.short': 'Collect 3 Tacos',
  'mission.l1_tapes_3.title': 'Collect 3 Tapes in the park',
  'mission.l1_tapes_3.short': 'Collect 3 Tapes',
  'mission.l1_fins_3.title': 'Collect 3 Surf Fins on Estrada do Farol',
  'mission.l1_fins_3.short': 'Collect 3 Fins',
  'mission.l1_score_2500.title': 'Reach 2,500 PTS session score',
  'mission.l1_score_2500.short': '2,500 PTS Session Score',
  'mission.l2_bert_layback.title': 'Land 2 Bert Slides or Laybacks',
  'mission.l2_bert_layback.short': '2 Bert Slides / Laybacks',
  'mission.l2_combo_1500.title': 'Land a 1,500-point combo',
  'mission.l2_combo_1500.short': '1,500 PTS Combo',
  'mission.l2_surfzone_8s.title': 'Hold >= 80% Flow (Surf-Zone) for 8 seconds',
  'mission.l2_surfzone_8s.short': '8s in Surf-Zone (80%+ Flow)',
  'mission.l3_flow_line.title': "Complete a 'Follow the Flow' line",
  'mission.l3_flow_line.short': "Complete 'Follow the Flow' Line",
  'mission.l3_pretzels_5.title': 'Collect all 5 Pretzels in one session',
  'mission.l3_pretzels_5.short': 'Collect all 5 Pretzels',
  'mission.l3_tacos_5.title': 'Collect all 5 Tacos in one session',
  'mission.l3_tacos_5.short': 'Collect all 5 Tacos',
  'mission.l3_tapes_5.title': 'Collect all 5 Tapes in one session',
  'mission.l3_tapes_5.short': 'Collect all 5 Tapes',
  'mission.l3_fins_5.title': 'Collect all 5 Surf Fins in one session',
  'mission.l3_fins_5.short': 'Collect all 5 Fins',
  'mission.l3_score_12000.title': 'Reach 12,000 points (Silver Medal)',
  'mission.l3_score_12000.short': '12,000 PTS (Silver Medal)',
  'mission.l4_indy_360.title': 'Land 3 Indy Grabs or 360 Airs',
  'mission.l4_indy_360.short': '3 Indy Grabs / 360 Spins',
  'mission.l4_hotspot_tricks.title': 'Score 2 tricks inside a 🔥 Hot-Spot zone',
  'mission.l4_hotspot_tricks.short': '2 Tricks in 🔥 Hot-Spot',
  'mission.l4_combo_4000.title': 'Land a 4,000-point combo',
  'mission.l4_combo_4000.short': '4,000 PTS Combo',
  'mission.l5_perfect_tricks.title': 'Land 4 different surf tricks in one session',
  'mission.l5_perfect_tricks.short': '4 Different Surf Tricks',
  'mission.l5_surfzone_15s.title': 'Hold >= 80% Flow (Surf-Zone) for 15 seconds',
  'mission.l5_surfzone_15s.short': '15s in Surf-Zone (80%+ Flow)',
  'mission.l5_score_25000.title': 'Reach 25,000 points (Gold Medal)',
  'mission.l5_score_25000.short': '25,000 PTS (Gold Medal)',
  'mission.l6_hotspot_4.title': 'Score 4 tricks inside a 🔥 Hot-Spot zone',
  'mission.l6_hotspot_4.short': '4 Tricks in 🔥 Hot-Spot',
  'mission.l6_combo_8000.title': 'Land an 8,000-point monster combo',
  'mission.l6_combo_8000.short': '8,000 PTS Monster Combo',
  'mission.l6_score_45000.title': 'Reach 45,000 points (💎 Sick Score)',
  'mission.l6_score_45000.short': '45,000 PTS (💎 Sick Score)',
  'mission.l7_flow_lines_2.title': "Complete 2 'Follow the Flow' lines in one session",
  'mission.l7_flow_lines_2.short': "2 'Follow the Flow' Lines",
  'mission.l7_surfzone_22s.title': 'Hold >= 80% Flow (Surf-Zone) for 22 seconds',
  'mission.l7_surfzone_22s.short': '22s in Surf-Zone',
  'mission.l7_snaps_5.title': 'Land 5 Snaps or Bert Slides on the lip',
  'mission.l7_snaps_5.short': '5 Snaps / Bert Slides',

  // MUC Park Crew Encounters (Issue #37)
  'crew.sepp.name': 'Opa Sepp & Wasti',
  'crew.michi.name': 'Planespotter Michi',
  'crew.kai.name': 'Surfer-Coach Kai',
  'crew.sepp.interactDesktop': '💬 [E] Talk to Opa Sepp',
  'crew.sepp.interactTouch': '💬 Talk to Opa Sepp',
  'crew.michi.interactDesktop': '💬 [E] Talk to Michi',
  'crew.michi.interactTouch': '💬 Talk to Michi',
  'crew.kai.interactDesktop': '💬 [E] Talk to Coach Kai',
  'crew.kai.interactTouch': '💬 Talk to Coach Kai',
  'crew.sepp.dialogueStarted':
    "Servus! Wasti dropped his 4 golden treats around the bowls. Shred the park and grab 'em for me, young surfer!",
  'crew.sepp.dialogueReminder':
    'Keep carving! {collected}/{total} treats found so far — check the deep bowls and cradle!',
  'crew.sepp.dialogueJustCompleted':
    "Sauber! All 4 treats saved! Wasti is stoked — here's +2,500 PTS for your line!",
  'crew.sepp.dialogueCompletedChat':
    'Top flow today! Wasti is still munching his golden treats — keep shredding!',
  'crew.michi.dialogueStarted':
    'Yo! A heavy landing shook my 4 SD cards onto the plaza & bowls. Grab all 4 before security sweeps!',
  'crew.michi.dialogueReminder':
    'Nice shots! {collected}/{total} SD cards recovered — hit the spine and corner bowls!',
  'crew.michi.dialogueJustCompleted':
    'Legend! All 4 SD cards back — those runway clips are fire! Take +2,500 PTS!',
  'crew.michi.dialogueCompletedChat':
    'Editing the runway surfskate reel right now — go send a clean Air off the hip!',
  'crew.kai.dialogueStarted':
    'Aloha! The morning tide scattered my 4 surf fins across the bowl & big wave. Carve the park and grab all 4!',
  'crew.kai.dialogueReminder':
    'Sick flow! {collected}/{total} surf fins found — check the deep bowl, clover pocket, surf hip & big wave!',
  'crew.kai.dialogueJustCompleted':
    'Yew!! All 4 surf fins back! Pure California endless wave energy — take +2,500 PTS!',
  'crew.kai.dialogueCompletedChat':
    "Sun's hitting that California swell just right — go lay down a deep Bert slide in the bowl!",
  'crew.sepp.collectToast': '🦴 {collected}/{total} GOLDEN TREATS',
  'crew.michi.collectToast': '💾 {collected}/{total} SD CARDS',
  'crew.kai.collectToast': '🏄 {collected}/{total} SURF FINS',
  'crew.sepp.missionTitle': "Crew: Help Opa Sepp & Wasti find 4 Golden Treats",
  'crew.sepp.missionShort': "Sepp & Wasti's 4 Treats",
  'crew.michi.missionTitle': "Crew: Recover Michi's 4 Lost SD Cards",
  'crew.michi.missionShort': "Michi's 4 SD Cards",
  'crew.kai.missionTitle': "Crew: Recover Coach Kai's 4 Surf Fins",
  'crew.kai.missionShort': "Kai's 4 Surf Fins",
  'crew.completedToast': '✅ {mission} • +{pts} PTS & +1 MISSION!',
  'crew.completedBanner': 'CREW QUEST COMPLETE! +{pts} PTS',
  'crew.sepp.hype1': 'Clean shred, kid — proper surf style! (+500 CROWD HYPE)',
  'crew.sepp.hype2': 'Whoa, even Wasti is barking for that one! (+500 CROWD HYPE)',
  'crew.michi.hype1': 'Money shot! Straight to the magazine! (+500 CROWD HYPE)',
  'crew.michi.hype2': '10/10 frame — caught every pixel! (+500 CROWD HYPE)',
  'crew.kai.hype1': 'Shaka! Pure endless-wave style on that wall! (+500 CROWD HYPE)',
  'crew.kai.hype2': 'Full Venice Beach shred — barreled that pocket! (+500 CROWD HYPE)',
  'stunt.jetwashBanner': '✈️ JETWASH STUNT! +2,000 PTS',
  // Farol Gigante: downhill race and wave shower
  'race.label': 'Downhill',
  'race.bannerStart': 'START',
  'race.bannerFinish': 'FINISH',
  'race.best': 'Best {time}',
  'race.goal': 'Goal {goal}',
  'race.split': 'Gate {n}  {delta}',
  'race.missed': 'Missed a gate!',
  'race.firstBest': 'First time set!',
  'race.newBest': 'New best! {delta}',
  'race.offBest': '{delta} to best',
  'race.hintTop': 'Again? Roll over BACK TO TOP on the right',
  'race.gold': '🥇 GOLD! {time} s +{pts}',
  'race.silver': '🥈 SILVER! {time} s +{pts}',
  'race.bronze': '🥉 BRONZE! {time} s +{pts}',
  'race.finished': '🏁 FINISH! {time} s +{pts}',
  'farol.waveShower': '🌊 WAVE SHOWER! +{pts}',

  'coverPick.title': '📸 Pick your cover shot',
  'coverPick.covers': '{done} / {total} covers',
  'coverPick.done': 'done',
  'coverPick.cab': 'Pickup jump',
  'coverPick.cabTask': 'Jump over the pickup roof at 30 km/h or more. {sec} seconds, +{pts} points.',
  'coverPick.pool': 'Fort pool',
  'coverPick.poolTask': 'Land 3 tricks in the fort pool. {sec} seconds, +{pts} points.',
  'coverPick.gap': 'Jet ski gap',
  'coverPick.gapTask': 'Jump clean over the rescue jet ski. {sec} seconds, +{pts} points.',
  'coverPick.close': 'Not now',
  'coverPick.start': "Let's shoot!",
  'cover.aria': 'Magazine cover: {headline}, {rider} at Farol Gigante',
  'cover.title': 'You made the cover!',
  'cover.download': 'Download cover',
  'cover.share': 'Share',
  'cover.keep': 'Keep riding',
  'cover.results': 'To the results',
  'cover.saved': 'Saved as {file}',
  'cover.failed': 'Saving did not work. Please try again.',
  'cover.tagline': 'The surfskate magazine',
  'cover.issue': 'Issue {n}',
  'cover.price': '€6.90 or one clean landing',
  'cover.nightIssue': 'The night issue',
  'cover.cabKicker': '{rider} vs. the parked pickup',
  'cover.poolKicker': '{rider} goes to the deep end',
  'cover.gapKicker': '{rider} skips the jet ski',
  'cover.jumpDeck': '{speed} km/h and {air} seconds without a road.',
  'cover.jumpDeckNoAir': '{speed} km/h straight over the roof.',
  'cover.gapDeckNoAir': '{speed} km/h straight over the trailer.',
  'cover.pumpHead': 'WALL TO WALL FLOW',
  'cover.poolDeck': 'On the pool menu: {tricks}.',
  'cover.poolDeckNone': '{speed} km/h between four old walls.',
  'cover.bailT': 'And the landing?',
  'cover.bailS': 'Not pictured. Ask the asphalt.',
  'cover.swellT': 'Swell rush!',
  'cover.swellS': 'Shot while the Atlantic was going off',
  'cover.feeT': '{pts} points',
  'cover.feeS': 'What this photo paid',
  'cover.cab1T': '“It was parked there!”',
  'cover.cab1S': 'The pickup owner speaks out',
  'cover.pool1T': 'Who drained the pool?',
  'cover.pool1S': 'The fort denies everything',
  'cover.gap1T': 'Rescue ski rescued',
  'cover.gap1S': 'It never saw them coming',
  'cover.gullsT': 'Gulls of Farol',
  'cover.gullsS': 'The only locals who heckle',
  'cover.bushT': 'Bushing test',
  'cover.bushS': 'Soft, softer, sofa',
  'cover.pushT': 'Never push again',
  'cover.pushS': 'Our hill does it for you',
  'cover.nightT': 'Lights out',
  'cover.nightS': 'One flash, one try',

  'dt.spot.light': 'Over the Light',
  'dt.spot.stairs': 'Stairs',
  'dt.spot.deathbox': 'Death Box',
  'dt.spot.coping': 'Deep End Coping',
  'dt.spots.king': '👑 POOL KING! +{pts}',
  'dt.spots.nextOrder': 'Next round: hit the spots in the order they glow',
  'dt.spots.nextTimed': 'Next round: all four spots in {sec} s',
  'dt.spots.timeUp': 'Time is up. The spots are open again',
  'dt.knock.chaos': '💥 BACKYARD CHAOS! +{pts}',
  'dt.shout.1': 'My gnomes! Those are collectibles!',
  'dt.shout.2': 'I heard that! That was my good flowerpot!',
  'dt.shout.3': 'Pick that up! And the flamingo too!',
  'dt.shout.chaos': 'EVERYTHING! You knocked over EVERYTHING!',
  'dt.dog.banner': '🐕 CATCH THE DOG!',
  'dt.dog.title': 'GNOME THIEF',
  'dt.dog.text': 'Something is coming through the fence…',
  'dt.dog.steal': 'He has a gnome! Ride up close to catch him',
  'dt.dog.caught': '🐕 GOOD BOY! +{pts}',
  'dt.dog.doneTitle': 'GOOD BOY!',
  'dt.dog.doneText': 'Gnome saved. He is staying to watch you ride',
  'dt.dog.doneAgain': 'Caught again. He just loves this game',
  'dt.dog.goneTitle': 'GOT AWAY!',
  'dt.dog.goneText': 'What a grin. He will be back',
  'dt.quake.banner': '🌋 RIDE THE QUAKE!',
  'dt.quake.title': 'EARTHQUAKE',
  'dt.quake.text': 'Into the pool! Catch the glowing wave and pump on it',
  'dt.quake.ride': '🌋 QUAKE RIDE +{pts}',
  'dt.quake.pump': '🌊 QUAKE PUMP +{pts}',
  'dt.quake.doneTitle': 'SHAKE RIDER!',
  'dt.quake.doneText': 'You surfed an earthquake',
  'dt.quake.goneTitle': 'ALL QUIET',
  'dt.quake.goneText': 'Next time drop into the pool when it shakes',
  'dt.ufo.banner': '🛸 GET INTO THE LIGHT!',
  'dt.ufo.title': 'NIGHT VISITOR',
  'dt.ufo.text': 'Ride inside the light beam for 6 seconds',
  'dt.ufo.done': '🛸 CLOSE ENCOUNTER! +{pts}',
  'dt.ufo.doneTitle': 'THEY LIKE YOU!',
  'dt.ufo.doneText': 'You feel strangely light. Jump!',
  'dt.ufo.goneTitle': 'GONE',
  'dt.ufo.goneText': 'Nobody will believe you',
  'dt.sprinkler.banner': '💦 RIDE THROUGH THE WATER!',
  'dt.sprinkler.title': 'SPRINKLER',
  'dt.sprinkler.text': 'Mr. Henderson turned it on. Cool down in the spray!',
  'dt.sprinkler.wet': '💦 REFRESHED +{pts}',
  'dt.sprinkler.doneTitle': 'NICE AND COOL',
  'dt.sprinkler.doneText': 'He meant that as a punishment',
  'dt.sprinkler.goneTitle': 'STILL DRY',
  'dt.sprinkler.goneText': 'The lawn says thanks',

  'pacifica.bigSwellIncoming': '🌊 BIG SWELL INCOMING! HIT THE LIP!',
  'pacifica.barrelStunt': '🌊 PACIFIC BARREL',
  'pacifica.tileSlash': '🌊 TILE SLASH',
  'pacifica.poolTransfer': '🌊 POOL TRANSFER',
  'pacifica.crowdHype': '🙌 BOARDWALK YEW!',

  // AFTER HOURS: 5-Star Park-Verbot (Issue #38)
  'wanted.outlawBadge': '🚨 OUTLAW 2.5×',
  'wanted.bustedLabel': 'BUSTED',
  'wanted.bustedBanner': '🚨 BUSTED!',
  'wanted.bustedToast': '🚨 BUSTED! Security cleared your combo — push off & ride on!',
  'wanted.signKnockedToast': '🚫 SIGN SMASHED ({count}/{total})! PARK-VERBOT HEAT!',
  'wanted.star1Toast': '★☆☆☆☆ 1★ ORDNUNGSAMT PATROL — DODGE THE FLASHLIGHT!',
  'wanted.star2Toast': '★★☆☆☆ 2★ SEGWAY-SECURITY IN PURSUIT!',
  'wanted.star3Toast': '★★★☆☆ 3★ POLICE DRONE — 2.5× OUTLAW SPOTLIGHT ACTIVE!',
  'wanted.star4Toast': '★★★★☆ 4★ MUC HELI-SPOTLIGHT LOCKED ON!',
  'wanted.star5Toast': "★★★★★ 5★ MAX HEAT! HIT BAYERN PAY'N'SPRAY TO ESCAPE!",
  'wanted.sprayEscapeBanner': '🎨 SPRAYED! +{pts} PTS',
  'wanted.sprayEscapeToast': '🎨 SPRAYED & LOST THE HEAT! +{pts} PTS',
  'wanted.daylightEscapeBanner': '☀️ DAYLIGHT ESCAPE! +1,000 PTS',
  'wanted.daylightEscapeToast': '☀️ DAYLIGHT ESCAPE! +1,000 PTS — Heat cleared by sunrise!',

  // Unlockable Surfskate Boards (Issue #45)
  'board.the_spiral.tagline': 'Balanced Allrounder • Smooth Wood Flow',
  'board.isar_swallowtail.tagline': 'Nimble Carver • Crisp Retro Swallowtail',
  'board.sunset_cruiser.tagline': 'High-Speed Flow • Miami Sunset Pintail',
  'board.golden_pretzel.tagline': 'Pro Legend • Brushed Gold & Gold Trail',
  'board.statCarve': 'CARVE',
  'board.statSpeed': 'SPEED',
  'board.statPop': 'POP',
  'board.unlockSwallowtail': '🔒 LVL 2 (3 MISSIONS)',
  'board.unlockSunset': '🔒 LVL 3 (6 MISSIONS)',
  'board.unlockGolden': '🔒 LVL 4 / 25,000 PTS',
  'board.lockedFallbackToast': '🔒 {locked} locked — riding {active}',
  'board.unlockedToast': '🛹 NEW BOARD UNLOCKED: {board}!',
} as const;

export type TranslationKey = keyof typeof EN_TRANSLATIONS;

const DE_TRANSLATIONS: Record<TranslationKey, string> = {
  // App & Loader
  'app.title': 'SRFSK8 — 3D-Surfskate-Spiel',
  'loader.text': 'Lade SRFSK8 Game',

  // Common
  'common.close': 'SCHLIESSEN',
  'common.done': 'FERTIG',
  'common.save': '🏆 SPEICHERN',

  // Landing Top Utility Nav
  'nav.leaderboard': 'RANGLISTE',
  'nav.leaderboardTitle': 'Globale Top-Scores / Rangliste',
  'nav.soundTitle': 'Sound / Musik umschalten [M]',
  'nav.soundOn': 'SOUND: AN',
  'nav.soundOff': 'SOUND: AUS',
  'nav.qualityTitle': 'Grafikqualität umschalten [Q]',
  'nav.qualityLabel': 'QUALITÄT: {label}',
  'nav.fullscreenTitle': 'Vollbild umschalten',
  'nav.fullscreen': 'VOLLBILD',
  'nav.exitFullscreen': 'VOLLBILD BEENDEN',
  'nav.help': 'STEUERUNG',
  'nav.helpTitle': 'Steuerung & Hilfe',
  'nav.terms': 'IMPRESSUM / DATENSCHUTZ',
  'nav.termsTitle': 'Impressum & Datenschutzerklärung',
  'nav.langTitle': 'Sprache wechseln: Deutsch / English',
  'nav.settings': 'OPTIONEN',
  'nav.settingsTitle': 'Einstellungen & Menü',
  'nav.settingsMenuTitle': 'EINSTELLUNGEN & MENÜ',
  'nav.soundMenuLabel': 'Sound & Musik',
  'nav.qualityMenuLabel': 'Grafikqualität',
  'nav.fullscreenMenuLabel': 'Vollbild',
  'nav.langMenuLabel': 'Sprache',
  'nav.tutorialMenuLabel': 'Tutorial',
  'nav.tutorialTitle': 'Interaktives Tutorial starten',
  'nav.termsMenuLabel': 'Impressum & Datenschutz',
  'nav.stateOn': 'AN',
  'nav.stateOff': 'AUS',

  // Landing Setup & Mode
  'landing.setup': 'SETUP',
  'landing.skater': 'SKATER',
  'landing.skatepark': 'SKATEPARK',
  'landing.board': 'BOARD',
  'landing.trucks': 'ACHSEN',
  'truck.smooth': 'Ruhig',
  'truck.smoothHint': 'Lenkt träger, weite Bögen',
  'truck.balanced': 'Neutral',
  'truck.balancedHint': 'Ausgewogen, für alles',
  'truck.snappy': 'Direkt',
  'truck.snappyHint': 'Lenkt flinker, enge Bögen',
  'landing.moreToCome': 'BALD MEHR!',
  'landing.noticePark':
    'Sag uns auf <a href="https://www.instagram.com/surfskate_munich/" target="_blank" rel="noopener noreferrer">@surfskate_munich</a>, welchen <strong>Skatepark</strong> du als nächstes willst!',
  'landing.noticeBoard':
    'Sag uns auf <a href="https://www.instagram.com/surfskate_munich/" target="_blank" rel="noopener noreferrer">@surfskate_munich</a>, welches <strong>Board</strong> du als nächstes willst!',
  'landing.showPhoto': 'Foto anzeigen',
  'landing.showBoard': 'Board-Icon anzeigen',
  'landing.riderLabel': '🏷️ RIDER',
  'landing.riderPlaceholder': 'Rider-Name',
  'landing.gameMode': 'SPIELMODUS',
  'landing.modeJam': '2-MIN JAM',
  'landing.modeFlowCup': 'FLOW CUP',
  'landing.modeZen': 'FREE SURF',
  'landing.dropIn': 'DROP IN',
  'landing.pressEnter': 'ENTER',
  'landing.challenges': 'CHALLENGES',
  'landing.missionsCount': '{done}/{total} FERTIG',

  // Game Mode Descriptions
  'mode.jamDesc': '⏱️ 120s Highscore-Jagd — Carve Hot-Spots, lande Tricks & sammle Brezeln.',
  'mode.jamDescPacifica': '⏱️ 120s Highscore-Jagd — Carve Hot-Spots, lande Tricks & sammle Tacos.',
  'mode.flowCupDesc': '🌊 Follow the Flow — Carve durch Gates, halt den Speed & locke Lines.',
  'mode.zenDesc': '🌅 Endlos Free Surf — Kein Timer, kein Stress: cruise den Bowl bei Sunset.',

  // Leaderboard Modal
  'lb.badge': 'GLOBALE TOP 15 HIGHSCORES',
  'lb.title': '🏆 RANGLISTE',
  'lb.sourceGlobal': 'GLOBAL LIVE',
  'lb.sourceLocal': 'LOKALE VORSCHAU',
  'lb.tabAll': '🌍 ALLE PARKS',
  'lb.tabWiesengrund': '🌲 IM WIESENGRUND',
  'lb.tabAirport': '✈️ AIRPORT PARK',
  'lb.tabPacifica': '🌴 PACIFICA BOWL',
  'lb.tabDogtown': '📼 DOGTOWN BACKYARD',
  'lb.tabFarol': '⚓ FAROL GIGANTE',
  'lb.loading': '⏳ Lade Rangliste...',
  'lb.empty': '🏄 Noch keine Scores eingetragen — starte eine 2-Min Session und hol dir Platz #1!',
  'lb.youTag': 'DU',
  'lb.footerHint': 'Jeder Rider behält seinen persönlichen Best-Score.',

  // Mobile Portrait Rotate Hint (Issue #40)
  'mobile.rotateHint': 'Für die beste Game-Experience Handy horizontal halten',

  // Help & Controls Modal
  'help.badge': 'SPIELANLEITUNG',
  'help.title': 'STEUERUNG & BOWL-GUIDE',
  'help.tabMobile': '📱 Touch-Steuerung',
  'help.tabKeyboard': '⌨️ PC Tastatur',
  'help.mobileSectionTitle': '📱 SMARTPHONE / TOUCH-STEUERUNG',
  'help.mobCarve': '<strong>Einlenken &amp; Bowl-Wände:</strong> In den Bowl-Wänden carven &amp; Schwung aufbauen',
  'help.mobPump': '<strong>Schwung holen:</strong> Pushen aus dem Stand &amp; in der Transition pumpen für Speed',
  'help.mobBrake': '<strong>Abbremsen:</strong> Kontrollieren &amp; Tempo drosseln',
  'help.mobOllie': '<strong>Abspringen:</strong> An der Lippe für Airs abspringen (in der Luft halten für Indy Grab)',
  'help.mobTrick':
    '<strong>Smart Surf-Trick:</strong> Kontextabhängig Bert Slide, Layback, Lip Snap &amp; 360 passend zu Carve &amp; Lippe',
  'help.mobCompress': '<strong>Kompression:</strong> Tief in die Knie gehen (Speed aufbauen vor Transition / für Airs loslassen)',
  'help.kbSectionTitle': '⌨️ PC TASTATUR-STEUERUNG',
  'help.kbCarveKey': '← / → oder A / D',
  'help.kbCarve':
    '<strong>Carve &amp; Pump:</strong> Rhythmisch links ↔ rechts carven, um ohne ↑/W auf Top-Speed zu pumpen',
  'help.kbPushKey': '↑ oder W',
  'help.kbPush': '<strong>Push-Off:</strong> Aus dem Stand anrollen &amp; Schwung holen',
  'help.kbBrakeKey': 'ALT',
  'help.kbBrake': '<strong>Bremsen / Anhalten:</strong> Tempo drosseln &amp; sauber anhalten',
  'help.kbCompressKey': '↓ / SHIFT oder S / SHIFT',
  'help.kbCompress': '<strong>Compress / Wall-Pump:</strong> In Transitions &amp; Bowl-Wänden ducken für Speed',
  'help.kbOllie': '<strong>Ollie &amp; Grab:</strong> Abspringen an der Coping-Kante / Halten für Indy Grab',
  'help.kbTricksKey': 'C (oder Q/W/A/S)',
  'help.kbTricks':
    '<strong>Smart Surf-Trick [C]:</strong> Löst passend zum Carve Snap, Bert Slide, Layback oder FS 360 aus! (Direkt: Q/W/A/S oder O/P/K/L)',
  'help.kbCam': '<strong>Kamera:</strong> Follow Cam, Filmer-Cam oder 3D-Orbit',
  'help.proTip':
    '💡 <strong>TIPP:</strong> Pumpe im Links-Rechts-Rhythmus für Top-Speed, drücke <strong>[C]</strong> im Carve für Bert Slides &amp; Lip Snaps und nutze COMPRESS + OLLIE an den Bowl-Wänden!',
  'help.tutorialBtn': '🎓 Tutorial',
  'help.okBtn': 'VERSTANDEN & LOS',

  // Interactive Live Learn-by-Doing Tutorial (#tutorial-hud)
  'tutorial.skip': 'Überspringen',
  'tutorial.stepCounter': '{step}/{total}',
  'tutorial.doneBadge': '✓ TOP!',

  'tutorial.s1.promptDesktop': 'VORWÄRTS PUSHEN {key}',
  'tutorial.s1.promptTouch': 'TIPPE {pill}',
  'tutorial.s1.hint': 'Halten zum Anstoßen & Losrollen',

  'tutorial.s2.promptDesktop': 'LINKS & RECHTS CARVEN {keys}',
  'tutorial.s2.promptTouch': 'CARVE {keys}',
  'tutorial.s2.hint': 'In beide Richtungen lehnen {left} {right}',

  'tutorial.s3.promptDesktop': 'PUMP FÜR SPEED {keys}',
  'tutorial.s3.promptTouch': 'PUMP IM RHYTHMUS: {carve} ODER {compress}',
  'tutorial.s3.hintDesktop': 'Carve links ↔ rechts im Takt (oder {compress} an Walls halten) — von 10 → 16+ km/h',
  'tutorial.s3.hintTouch': 'Carve ◀ ↔ ▶ im Takt (oder COMPRESS an Walls) für 10 → 16+ km/h!',

  'tutorial.s4.promptDesktop': 'HART CARVEN + {keys} DRÜCKEN',
  'tutorial.s4.promptTouch': 'CARVEN + {pill} TIPPEN',
  'tutorial.s4.hint': 'Tief einlenken & [C] drücken für Bert Slide oder Layback!',
  'tutorial.s4.hintTouch': 'Tief einlenken & TRICK tippen für Bert Slide oder Layback!',
  'tutorial.s4.hintHold': 'Halten bis der Trick steht!',
  'tutorial.s4.hintFaster': 'Erst etwas schneller carven, dann [C] / TRICK drücken!',

  'tutorial.s5.promptDesktop': 'OLLIE SPRINGEN {key}',
  'tutorial.s5.promptTouch': 'TIPPE {pill}',
  'tutorial.s5.hint': 'Spring ab — auf Flat oder an der Bowl-Wall!',

  'tutorial.completeTitle': '🤙 BEREIT ZUM SHREDDEN!',
  'tutorial.completeHint': 'Timer läuft — hol dir den Highscore!',

  // Terms & Impressum Modal
  'terms.badge': 'RECHTLICHES, IMPRESSUM & DATENSCHUTZ',
  'terms.title': 'SRFSK8 MUNICH — IMPRESSUM, DATENSCHUTZ & NUTZUNG',
  'terms.okBtn': 'VERSTANDEN & SCHLIESSEN',

  // Flow Line Export Modal
  'flowModal.badge': 'DEV-MODUS • WAYPOINTS RECORDER',
  'flowModal.title': '🌊 FLOW LINE EXPORT',
  'flowModal.titleCount': '🌊 FLOW LINE EXPORT ({count} PKT)',
  'flowModal.desc':
    'Deine eigene Flow Line wurde live im Skatepark aufgezeichnet! Kopiere dieses Snippet in den Chat oder direkt in <code class="flowline-code">FlowLineChallenge.WAYPOINTS_2D</code>:',
  'flowModal.copyBtn': '📋 WAYPOINTS KOPIEREN',
  'flowModal.copiedBtn': 'IN ZWISCHENABLAGE KOPIERT! ✓',
  'flowModal.testBtn': '▶ AUFGEZEICHNETE LINE TESTEN',

  // Session Summary Modal
  'summary.kicker': '2-MINUTEN-SESSION BEENDET',
  'summary.newHighScore': '★ NEUER HIGHSCORE!',
  'summary.finalScore': 'ENDSCORE',
  'summary.bestCombo': 'BESTE LINE-COMBO',
  'summary.pretzels': 'BREZELN',
  'summary.tacos': 'TACOS',
  'summary.tapes': 'TAPES',
  'summary.fins': 'FINNEN',
  'summary.challengesTitle': 'SURF-CHALLENGES',
  'summary.lbTitle': '🏆 GLOBALER HIGHSCORE',
  'summary.riderPlaceholder': 'Rider-Name (min. 2 Zeichen)',
  'summary.saveBtn': '🏆 SPEICHERN',
  'summary.retryBtn': '↻ NOCHMAL FAHREN (SPACE)',
  'summary.garageBtn': '🏠 ZURÜCK ZUR GARAGE',
  'summary.missionComplete': 'GESCHAFFT!',
  'summary.lbEnterName': 'Rider-Namen eingeben & SPEICHERN klicken für die Rangliste!',
  'summary.lbNeedScore': 'Score > 0 erforderlich für die Rangliste.',
  'summary.lbNameMinError': 'Bitte mindestens 2 Zeichen eingeben (Buchstaben/Zahlen).',
  'summary.lbScoreMinError': 'Score muss größer als 0 sein.',
  'summary.lbSaving': '⏳ Speichere Score...',
  'summary.lbSaveFailed': 'Speichern fehlgeschlagen.',
  'summary.lbRank': 'Platz #{rank}',
  'summary.lbSaved': 'Gespeichert',
  'summary.lbNewBest': ' • ★ NEUER BESTWERT!',
  'summary.lbLocalTag': ' (Lokale Vorschau)',
  'summary.lbBestLine': '✅ {rankText} • Bestwert: {bestText}{newBestTag}{sourceTag}',
  'summary.lbEmpty': 'Noch keine Park-Einträge — sichere dir Platz #1!',

  // LeaderboardService errors
  'lbErr.nameMin': 'Rider-Name muss mindestens 2 Zeichen lang sein.',
  'lbErr.scoreRange': 'Score muss zwischen 1 und 500.000 liegen.',
  'lbErr.invalidInput': 'Ungültige Eingabe.',

  // In-Game HUD
  'hud.session': 'Session',
  'hud.freeSurf': 'Free Surf',
  'hud.zenTimer': '∞ ZEN SURF',
  'hud.overtime': '🔥 OVERTIME!',
  'hud.keepCombo': 'Combo halten!',
  'hud.score': 'Punkte',
  'hud.bestLine': 'Beste Line',
  'hud.pretzels': 'Brezeln',
  'hud.pretzelTitle': 'Münchner Brezeln (+50 Pkt je, +500 alle)',
  'hud.tacos': 'Tacos',
  'hud.tacoTitle': 'California Street Tacos (+50 Pkt je, +500 alle)',
  'hud.tapes': 'Tapes',
  'hud.tapeTitle': '70er Retro-Mixtape-Kassetten (+50 Pkt je, +500 alle)',
  'hud.fins': 'Finnen',
  'hud.finTitle': 'Farol Gigante Big-Wave Surf-Finnen (+50 Pkt je, +500 alle)',
  'hud.challenges': 'CHALLENGES',
  'hud.garage': 'Garage',
  'hud.garageTitle': 'Zurück zur Garage / Startseite [ESC]',
  'hud.flow': 'Flow',
  'hud.surfZone': '🔥 SURF-ZONE 1.5X',
  'hud.lean': 'Neigung',
  'hud.perfectPump': 'PERFECT PUMP',
  'hud.pumpSurgeRail': '⚡ PUMP!',
  'hud.pumpSurgeWall': '⚡ WALL PUMP!',
  'hud.wallCueCompressDesktop': '⬇ COMPRESS [{key}]',
  'hud.wallCueCompressTouch': '⬇ COMPRESS',
  'hud.wallCueExtendDesktop': '⬆ EXTEND! LOSLASSEN',
  'hud.wallCueExtendTouch': '⬆ LOSLASSEN!',
  'hud.ctxTrickBertDesktop': '[C] BERT SLIDE',
  'hud.ctxTrickBertTouch': 'TRICK → BERT SLIDE',
  'hud.ctxTrickLaybackDesktop': '[C] LAYBACK',
  'hud.ctxTrickLaybackTouch': 'TRICK → LAYBACK',
  'hud.ctxTrickSnapDesktop': '[C] LIP SNAP!',
  'hud.ctxTrickSnapTouch': 'TRICK → LIP SNAP!',
  'hud.ctxTrickReverseDesktop': '[C] FS 360!',
  'hud.ctxTrickReverseTouch': 'TRICK → FS 360!',
  'hud.hotSpotInside': '🔥 2X HOT-SPOT AKTIV • {spot} ({sec}s)',
  'hud.hotSpotOutside': '🔥 HOT-SPOT: {spot} (2X PUNKTE — {sec}s)',
  'hud.hotSpotToast': '🔥 HOT-SPOT: {spot} (2X PUNKTE — {sec}s)!',
  'hud.missionCompleteToast': '🎯 MISSION ERFÜLLT: {title}!',
  'hud.rankUpToast': '👑 RANG-AUFSTIEG: {rank}!',
  'hud.rankUpBanner': 'RANG-AUFSTIEG: {title}!',
  'hud.flowCupBanner': '🌊 FLOW CUP — FOLGE DER LINE!',
  'hud.autoQualityBanner': 'AUTO-QUALITÄT: {quality}',
  'hud.surfChallengesRank': 'Surf-Challenges • {rank}',

  // HUD Snap / Indy / Coach Hints
  'hud.indyHold': 'INDY GRAB — SPACE HALTEN',
  'hud.indyTweak': 'INDY HALTEN!',
  'hud.snapReady': 'SNAP BEREIT — {key} drücken',
  'hud.snapTooSlow': 'Zu langsam für Snap',
  'hud.snapTooFast': 'Zu schnell für Snap',
  'hud.wipeoutPrefix': 'WIPEOUT: {reason}',
  'hud.wipeoutFallback': 'Lande gerade in Fahrtrichtung!',
  'hud.pushTouch': 'Tippe ▲ PUMP zum Losfahren',
  'hud.pushKey': 'Drücke {key} einmal zum Losfahren',

  // Physics / Controller Hints & Bail Reasons
  'ctrl.coachAligned': 'Sauber landen: Board in Fahrtrichtung ausrichten!',
  'ctrl.coachPumpNow': 'Jetzt PUMPEN: abwechselnd ← → im Rhythmus für Speed',
  'ctrl.coachPumpCruise': 'Top Speed — PUMP: abwechselnd ← → im Rhythmus (≈ 1x pro Sekunde)',
  'ctrl.coachTooSlowPush': 'Zu langsam zum Pumpen — drücke ↑ einmal zum Pushen',
  'ctrl.coachTooHectic': 'Zu hektisch! Verlangsame deinen ← → Rhythmus',
  'ctrl.coachFasterRhythm': 'Schnellerer Rhythmus: ← → ca. zweimal pro Sekunde wechseln',
  'ctrl.bailGrab': 'GRAB VOR DER LANDUNG LOSLASSEN!',
  'ctrl.bailBackwards': 'RÜCKWÄRTS GELANDET!',
  'ctrl.bailNotAligned': 'NICHT IN FAHRTRICHTUNG GELANDET!',
  'ctrl.snapTopOfWall': 'SNAP: Fahr hoch bis an die Wall-Lippe!',
  'ctrl.snapFeedbackSlow': 'ZU LANGSAM!',
  'ctrl.snapFeedbackFast': 'ZU SCHNELL!',

  // HUD Dock (Tricks, Riding, Options)
  'dock.toggleTitle': 'Tricks & Optionen ein-/ausblenden [H]',
  'dock.toggleLabel': 'Tricks & Optionen',
  'dock.tricksTitle': 'Tricks',
  'dock.ridingTitle': 'Fahren',
  'dock.optionsTitle': 'Optionen',
  'dock.trickSmart': 'wählt automatisch Snap, Bert, Layback oder 360',
  'dock.trickSnap': 'oben an der Wall, richtiges Tempo',
  'dock.trickLayback': 'im schnellen, tiefen Turn halten',
  'dock.trickBert': 'beim Einlenken in den Turn halten',
  'dock.trickReverse': 'beim Carven → mit Speed',
  'dock.trickIndy': 'Ollie an der Wall, in der Luft halten',
  'dock.mobOllie': 'abspringen an Lippe / Airs',
  'dock.mobIndy': 'in der Luft halten',
  'dock.mobTrick': 'Air Spin & Coping Snap',
  'dock.mobBert': 'in der Kurve halten',
  'dock.mobLip': 'an der Bowl-Kante',
  'dock.mobCompress': 'Kniebeuge vor Transition',
  'dock.kbPush': 'einmal pushen aus dem Stand',
  'dock.kbCarve': 'im Rhythmus carven & pumpen für Top-Speed',
  'dock.kbBrake': 'bremsen &amp; anhalten',
  'dock.kbCompress': 'ducken / compress in Transitions &amp; Walls',
  'dock.kbOllie': 'Ollie',
  'dock.kbCam': 'Kamerapositionen & 3D-Orbit',
  'dock.kbSwitchWasd': 'auf WASD-Steuerung wechseln',
  'dock.kbSwitchArrows': 'auf Pfeiltasten wechseln',
  'dock.kbMusic': 'Musik stumm / <span class="key">N</span> nächster Song',
  'dock.mobRideCarve': 'carven — in den Bowl-Wänden carven',
  'dock.mobRidePump': 'Schwung holen &amp; pushen',
  'dock.mobRideBrake': 'abbremsen &amp; kontrollieren',
  'dock.mobRideOllie': 'abspringen an der Lippe / Airs',
  'dock.mobRideTrick': 'Snap, Bert, Layback &amp; 360',
  'dock.mobRideCompress': 'Kniebeuge vor Transition',
  'dock.ctrlArrows': '🎮 Steuerung: Pfeiltasten [Tab]',
  'dock.ctrlWasd': '🎮 Steuerung: WASD [Tab]',
  'dock.aspectReel': '📱 9:16 IG Reel-Modus [R]',
  'dock.aspectDesktop': '🖥️ 16:9 Desktop [R]',
  'dock.atmosphereNight': '🌙 Flutlicht München Nacht',
  'dock.atmosphereGolden': '☀️ Golden Hour Sonnenuntergang',
  'dock.camFollow': '🎥 Follow-Cam [1]',
  'dock.camFilmer': '📹 Filmer-Cam [2]',
  'dock.camMural': '🌴 Palmen-Mural-Cam [3]',
  'dock.camOrbit': '🔍 3D-Orbit-Ansicht [4 / O]',
  'dock.truckSmooth': '🛹 Achsen: Ruhig [T]',
  'dock.truckBalanced': '🛹 Achsen: Neutral [T]',
  'dock.truckSnappy': '🛹 Achsen: Direkt [T]',
  'dock.autoShredOn': '🤖 Auto-Shred: AN [J]',
  'dock.manualControl': '🎮 Manuelle Steuerung [J]',
  'dock.musicTrack': '🎵 Track {track} [M] [N]',
  'dock.musicOff': '🔇 Musik: AUS [M]',
  'dock.qualityAuto': '⚡ Qualität: AUTO ({eff}) [U]',
  'dock.qualityHigh': '⚡ Qualität: HOCH [U]',
  'dock.qualityMedium': '⚡ Qualität: MITTEL [U]',
  'dock.qualityLow': '⚡ Qualität: PERFORMANCE [U]',
  'dock.touchOn': '📱 Touch-Steuerung: AN',
  'dock.touchOff': '📱 Touch-Steuerung: AUS',
  'dock.fullscreen': 'Vollbild',
  'dock.exitFullscreen': 'Vollbild beenden',
  'dock.respawn': '↺ Neustart [X]',
  'dock.garage': '🏠 Zurück zur Garage [ESC]',
  'dock.recFlowLine': '🔴 Flow Line aufnehmen',

  // Dev Flow Recorder HUD
  'rec.pillActive': '🔴 AUFN: {pts} PKT — [L] FERTIG',
  'rec.pillSaved': '📋 LINE: {pts} PKT — [{key}] NEU AUFN.',
  'rec.pillIdle': '🔴 FLOW LINE AUFN. [{key}]',
  'rec.btnStop': '⏹ STOPP [L]',
  'rec.btnStart': '🔴 LINE AUFN. [{key}]',
  'rec.hintRecording': '🔴 FLOW LINE AUFNAHME: {pts} Pkt — [L] drücken zum Beenden',
  'rec.bannerStart': '🔴 FLOW LINE AUFNAHME — SKATE & DRÜCKE [L] ZUM BEENDEN',
  'rec.hintStart': '🔴 AUFNAHME LÄUFT (1 Pkt) — [L] drücken zum Stoppen',
  'rec.bannerSaved': 'FLOW LINE GESPEICHERT: {pts} PKT!',
  'rec.hintSaved': 'FLOW LINE BEREIT — Fahr ins Start-Gate zum Testen',
  'rec.bannerCancelled': 'AUFNAHME ABGEBROCHEN (MIN. 3 PKT)',
  'rec.bannerTestReady': 'BEREIT ZUM TEST — FAHR ZUM START-GATE!',
  'rec.hintTestReady': '🌊 INS START-GATE FAHREN ZUM STARTEN',

  // Flow Line Challenge
  'flow.finishGate': '🏁 ZIEL-GATE',
  'flow.finishBonus': '+{pts} FLOW BONUS',
  'flow.pbStart': 'PB: {pb}s • REINFAREN ZUM START',
  'flow.parkChanged': 'PARK GEWECHSELT',
  'flow.lost': 'FLOW LINE VERLOREN!',
  'flow.tooFar': 'FLOW LINE BEENDET — ZU WEIT WEG!',
  'flow.newRecord': '🏆 NEUER REKORD! {time}s (+{pts} PTS)',
  'flow.complete': 'FLOW LINE GESCHAFFT! {time}s (+{pts} PTS)',

  // Pretzel & Taco Collectibles
  'pretzel.allBonus': '🥨 ALLE BREZELN! +500 BONUS!',
  'pretzel.single': '🥨 BREZEL! +50 ({count}/{total})',
  'taco.allBonus': '🌮 ALLE 5 TACOS! +500 BONUS!',
  'taco.single': '🌮 TACO! +50 ({count}/{total})',
  'tape.allBonus': '📼 ALLE 5 TAPES! +500 BONUS!',
  'tape.single': '📼 MIXTAPE! +50 ({count}/{total})',
  'fin.allBonus': '🌊 ALLE 5 FAROL GIGANTE FINNEN! +500 BONUS!',
  'fin.single': '🌊 SURF-FINNE! +50 ({count}/{total})',

  // Medals
  'medal.bronze': 'BRONZE MEDAILLE',
  'medal.silver': 'SILBER MEDAILLE',
  'medal.gold': 'GOLD MEDAILLE',
  'medal.sick': 'SICK SCORE LEGEND',
  'medal.none': 'SESSION BEENDET',
  'medal.bronzeShort': 'BRONZE',
  'medal.silverShort': 'SILBER',
  'medal.goldShort': 'GOLD',
  'medal.sickShort': 'SICK SCORE',

  // Near-Miss Hints
  'nearmiss.medalClose':
    "🔥 FAST {medalShort}! Nur noch {pts} Punkte bis {icon} {medalLabel}! Versuch's direkt nochmal!",
  'nearmiss.missionHalf':
    '⚡ FAST GESCHAFFT: Noch {rem}{unit} für deine Mission „{mission}“!',
  'nearmiss.nextGoal':
    '🎯 NÄCHSTES ZIEL: Noch {pts} Punkte bis {icon} {medalLabel} ({threshold} PTS)!',
  'nearmiss.sickLegend':
    '👑 SICK SCORE LEGEND! Du hast den Park komplett dominiert — knackst du deinen eigenen Rekord?',

  // Missions (Title & ShortTitle)
  'mission.l1_carves_snaps.title': 'Lande 3 Carves oder Snaps in einer Session',
  'mission.l1_carves_snaps.short': '3 Carves / Snaps landen',
  'mission.l1_pretzels_3.title': 'Sammle 3 Brezeln im Park',
  'mission.l1_pretzels_3.short': '3 Brezeln sammeln',
  'mission.l1_tacos_3.title': 'Sammle 3 Tacos im Park',
  'mission.l1_tacos_3.short': '3 Tacos sammeln',
  'mission.l1_tapes_3.title': 'Sammle 3 Tapes im Park',
  'mission.l1_tapes_3.short': '3 Tapes sammeln',
  'mission.l1_fins_3.title': 'Sammle 3 Surf-Finnen auf der Estrada do Farol',
  'mission.l1_fins_3.short': '3 Finnen sammeln',
  'mission.l1_score_2500.title': 'Erreiche 2.500 Punkte Session-Score',
  'mission.l1_score_2500.short': '2.500 PTS Session-Score',
  'mission.l2_bert_layback.title': 'Lande 2 Bert Slides oder Laybacks',
  'mission.l2_bert_layback.short': '2 Bert Slides / Laybacks',
  'mission.l2_combo_1500.title': 'Erreiche eine 1.500-Punkte-Combo',
  'mission.l2_combo_1500.short': '1.500 PTS Combo stehen',
  'mission.l2_surfzone_8s.title': 'Halte 8 Sekunden lang >= 80% Flow (Surf-Zone)',
  'mission.l2_surfzone_8s.short': '8s in der Surf-Zone (80%+ Flow)',
  'mission.l3_flow_line.title': "Schaffe eine 'Follow the Flow'-Line",
  'mission.l3_flow_line.short': "'Follow the Flow'-Line schaffen",
  'mission.l3_pretzels_5.title': 'Sammle alle 5 Brezeln in einer Session',
  'mission.l3_pretzels_5.short': 'Alle 5 Brezeln sammeln',
  'mission.l3_tacos_5.title': 'Sammle alle 5 Tacos in einer Session',
  'mission.l3_tacos_5.short': 'Alle 5 Tacos sammeln',
  'mission.l3_tapes_5.title': 'Sammle alle 5 Tapes in einer Session',
  'mission.l3_tapes_5.short': 'Alle 5 Tapes sammeln',
  'mission.l3_fins_5.title': 'Sammle alle 5 Surf-Finnen in einer Session',
  'mission.l3_fins_5.short': 'Alle 5 Finnen sammeln',
  'mission.l3_score_12000.title': 'Erreiche 12.000 Punkte (Silber-Medaille)',
  'mission.l3_score_12000.short': '12.000 PTS (Silber-Medaille)',
  'mission.l4_indy_360.title': 'Lande 3 Indy Grabs oder 360 Airs',
  'mission.l4_indy_360.short': '3 Indy Grabs / 360 Spins',
  'mission.l4_hotspot_tricks.title': 'Scorte 2 Tricks in einer 🔥 Hot-Spot-Zone',
  'mission.l4_hotspot_tricks.short': '2 Tricks im 🔥 Hot-Spot',
  'mission.l4_combo_4000.title': 'Erreiche eine 4.000-Punkte-Combo',
  'mission.l4_combo_4000.short': '4.000 PTS Combo stehen',
  'mission.l5_perfect_tricks.title': 'Lande 4 verschiedene Surf-Tricks in einer Session',
  'mission.l5_perfect_tricks.short': '4 verschiedene Surf-Tricks',
  'mission.l5_surfzone_15s.title': 'Halte 15 Sekunden lang >= 80% Flow (Surf-Zone)',
  'mission.l5_surfzone_15s.short': '15s in der Surf-Zone (80%+ Flow)',
  'mission.l5_score_25000.title': 'Erreiche 25.000 Punkte (Gold-Medaille)',
  'mission.l5_score_25000.short': '25.000 PTS (Gold-Medaille)',
  'mission.l6_hotspot_4.title': 'Scorte 4 Tricks in einer 🔥 Hot-Spot-Zone',
  'mission.l6_hotspot_4.short': '4 Tricks im 🔥 Hot-Spot',
  'mission.l6_combo_8000.title': 'Erreiche eine 8.000-Punkte-Monster-Combo',
  'mission.l6_combo_8000.short': '8.000 PTS Monster-Combo',
  'mission.l6_score_45000.title': 'Erreiche 45.000 Punkte (💎 Sick Score)',
  'mission.l6_score_45000.short': '45.000 PTS (💎 Sick Score)',
  'mission.l7_flow_lines_2.title': "Schaffe 2 'Follow the Flow'-Lines in einer Session",
  'mission.l7_flow_lines_2.short': "2 'Follow the Flow'-Lines",
  'mission.l7_surfzone_22s.title': 'Halte 22 Sekunden lang >= 80% Flow (Surf-Zone)',
  'mission.l7_surfzone_22s.short': '22s in der Surf-Zone',
  'mission.l7_snaps_5.title': 'Lande 5 Snaps oder Bert Slides an der Lip',
  'mission.l7_snaps_5.short': '5 Snaps / Bert Slides',

  // MUC Park Crew Encounters (Issue #37)
  'crew.sepp.name': 'Opa Sepp & Wasti',
  'crew.michi.name': 'Planespotter Michi',
  'crew.kai.name': 'Surfer-Coach Kai',
  'crew.sepp.interactDesktop': '💬 [E] Mit Opa Sepp sprechen',
  'crew.sepp.interactTouch': '💬 Mit Opa Sepp sprechen',
  'crew.michi.interactDesktop': '💬 [E] Mit Michi sprechen',
  'crew.michi.interactTouch': '💬 Mit Michi sprechen',
  'crew.kai.interactDesktop': '💬 [E] Mit Coach Kai sprechen',
  'crew.kai.interactTouch': '💬 Mit Coach Kai sprechen',
  'crew.sepp.dialogueStarted':
    "Servus! Dem Wasti san seine 4 goldenen Leckerli in die Bowls g'rollt. Schnapp sie dir beim Carven, junger Surfer!",
  'crew.sepp.dialogueReminder':
    "Weiter carven! Schon {collected}/{total} Leckerli g'funden — schau mal in die tiefen Bowls und ins Cradle!",
  'crew.sepp.dialogueJustCompleted':
    "Sauber g'macht! Alle 4 Leckerli g'rettet! Der Wasti freut si narrisch — hier san +2.500 PTS für dei Line!",
  'crew.sepp.dialogueCompletedChat':
    'A Wahnsinns-Flow heut! Der Wasti knabbert noch seine goldenen Leckerli — gib weiter Gas!',
  'crew.michi.dialogueStarted':
    "Servus! Bei 'ner harten Landung san mir 4 SD-Karten auf d'Plaza und in d'Bowls g'flogen. Hol sie dir!",
  'crew.michi.dialogueReminder':
    "Stark! {collected}/{total} SD-Karten g'sichert — check noch die Spine und die Corner-Bowls!",
  'crew.michi.dialogueJustCompleted':
    'Legende! Alle 4 SD-Karten wieder da — die Runway-Clips san der Hammer! Nimm +2.500 PTS!',
  'crew.michi.dialogueCompletedChat':
    "Ich schneid grad des Runway-Surfskate-Reel — hau noch an fetten Air über d'Hip!",
  'crew.kai.dialogueStarted':
    'Aloha! Die Flut hat meine 4 Surf-Finnen in der Bowl & auf der Big Wave verteilt. Schnapp sie dir beim Carven!',
  'crew.kai.dialogueReminder':
    'Geiler Flow! Schon {collected}/{total} Surf-Finnen — check Deep Bowl, Clover Pocket, Surf-Hip & Big Wave!',
  'crew.kai.dialogueJustCompleted':
    'Yew!! Alle 4 Surf-Finnen zurück! Echte California Endless-Wave-Energie — hier sind +2.500 PTS!',
  'crew.kai.dialogueCompletedChat':
    'Die kalifornische Abendsonne steht perfekt — zieh noch einen fetten Bert-Slide in die Bowl!',
  'crew.sepp.collectToast': '🦴 {collected}/{total} GOLD-LECKERLI',
  'crew.michi.collectToast': '💾 {collected}/{total} SD-KARTEN',
  'crew.kai.collectToast': '🏄 {collected}/{total} SURF-FINNEN',
  'crew.sepp.missionTitle': 'Crew: Hilf Opa Sepp & Wasti (4 Gold-Leckerli)',
  'crew.sepp.missionShort': 'Sepp & Wastis 4 Leckerli',
  'crew.michi.missionTitle': 'Crew: Finde Michis 4 verlorene SD-Karten',
  'crew.michi.missionShort': 'Michis 4 SD-Karten',
  'crew.kai.missionTitle': 'Crew: Finde Coach Kais 4 Surf-Finnen',
  'crew.kai.missionShort': 'Kais 4 Surf-Finnen',
  'crew.completedToast': '✅ {mission} • +{pts} PTS & +1 MISSION!',
  'crew.completedBanner': 'CREW-QUEST GESCHAFFT! +{pts} PTS',
  'crew.sepp.hype1': 'Sauber, Bua — des war a Brett! (+500 CROWD HYPE)',
  'crew.sepp.hype2': 'Ja mei, da wackelt ja da Dackel! (+500 CROWD HYPE)',
  'crew.michi.hype1': 'Perfekter Shot, direkt im Kasten! (+500 CROWD HYPE)',
  'crew.michi.hype2': 'Magazin-Cover-verdächtig! (+500 CROWD HYPE)',
  'crew.kai.hype1': 'Shaka! Reiner Endless-Wave-Style an der Wand! (+500 CROWD HYPE)',
  'crew.kai.hype2': 'Purer Venice-Beach-Shred — sauber durch die Pocket gecarvt! (+500 CROWD HYPE)',
  'stunt.jetwashBanner': '✈️ JETWASH STUNT! +2.000 PTS',
  // Farol Gigante: downhill race and wave shower
  'race.label': 'Downhill',
  'race.bannerStart': 'START',
  'race.bannerFinish': 'ZIEL',
  'race.best': 'Best {time}',
  'race.goal': 'Ziel {goal}',
  'race.split': 'Tor {n}  {delta}',
  'race.missed': 'Tor verpasst!',
  'race.firstBest': 'Erste Zeit steht!',
  'race.newBest': 'Neue Bestzeit! {delta}',
  'race.offBest': '{delta} zur Bestzeit',
  'race.hintTop': 'Nochmal? Rechts über BACK TO TOP rollen',
  'race.gold': '🥇 GOLD! {time} s +{pts}',
  'race.silver': '🥈 SILBER! {time} s +{pts}',
  'race.bronze': '🥉 BRONZE! {time} s +{pts}',
  'race.finished': '🏁 IM ZIEL! {time} s +{pts}',
  'farol.waveShower': '🌊 WELLENDUSCHE! +{pts}',

  'coverPick.title': '📸 Wähl dein Coverfoto',
  'coverPick.covers': '{done} / {total} Cover',
  'coverPick.done': 'geschafft',
  'coverPick.cab': 'Pickup-Sprung',
  'coverPick.cabTask': 'Spring mit mindestens 30 km/h über das Dach des Pickups. {sec} Sekunden, +{pts} Punkte.',
  'coverPick.pool': 'Fort-Pool',
  'coverPick.poolTask': 'Lande 3 Tricks im Fort-Pool. {sec} Sekunden, +{pts} Punkte.',
  'coverPick.gap': 'Jetski-Gap',
  'coverPick.gapTask': 'Spring sauber über den Rettungs-Jetski. {sec} Sekunden, +{pts} Punkte.',
  'coverPick.close': 'Jetzt nicht',
  'coverPick.start': "Los geht's!",
  'cover.aria': 'Magazin-Cover: {headline}, {rider} am Farol Gigante',
  'cover.title': 'Du bist auf dem Cover!',
  'cover.download': 'Cover herunterladen',
  'cover.share': 'Teilen',
  'cover.keep': 'Weiterfahren',
  'cover.results': 'Zum Ergebnis',
  'cover.saved': 'Gespeichert als {file}',
  'cover.failed': 'Speichern hat nicht geklappt. Bitte noch einmal versuchen.',
  'cover.tagline': 'Das Surfskate-Magazin',
  'cover.issue': 'Ausgabe {n}',
  'cover.price': '6,90 € oder eine saubere Landung',
  'cover.nightIssue': 'Die Nachtausgabe',
  'cover.cabKicker': '{rider} gegen den Pickup',
  'cover.poolKicker': '{rider} geht ins tiefe Becken',
  'cover.gapKicker': '{rider} überspringt den Jetski',
  'cover.jumpDeck': '{speed} km/h und {air} Sekunden ohne Straße.',
  'cover.jumpDeckNoAir': 'Mit {speed} km/h übers Dach.',
  'cover.gapDeckNoAir': 'Mit {speed} km/h über den Anhänger.',
  'cover.pumpHead': 'FLOW VON WAND ZU WAND',
  'cover.poolDeck': 'Auf der Pool-Karte: {tricks}.',
  'cover.poolDeckNone': '{speed} km/h zwischen vier alten Mauern.',
  'cover.bailT': 'Und die Landung?',
  'cover.bailS': 'Nicht im Bild. Frag den Asphalt.',
  'cover.swellT': 'Swell Rush!',
  'cover.swellS': 'Fotografiert, als der Atlantik tobte',
  'cover.feeT': '{pts} Punkte',
  'cover.feeS': 'So viel gab es für dieses Foto',
  'cover.cab1T': '„Der stand da geparkt!“',
  'cover.cab1S': 'Jetzt spricht der Pickup-Besitzer',
  'cover.pool1T': 'Wer hat das Wasser geklaut?',
  'cover.pool1S': 'Die Festung streitet alles ab',
  'cover.gap1T': 'Rettungsski gerettet',
  'cover.gap1S': 'Er hat nichts kommen sehen',
  'cover.gullsT': 'Möwen am Farol',
  'cover.gullsS': 'Die einzigen Locals, die pöbeln',
  'cover.bushT': 'Bushings im Test',
  'cover.bushS': 'Weich, weicher, Sofa',
  'cover.pushT': 'Nie wieder pushen',
  'cover.pushS': 'Unser Berg erledigt das',
  'cover.nightT': 'Licht aus',
  'cover.nightS': 'Ein Blitz, ein Versuch',

  'dt.spot.light': 'Über die Lampe',
  'dt.spot.stairs': 'Treppe',
  'dt.spot.deathbox': 'Death Box',
  'dt.spot.coping': 'Deep End Coping',
  'dt.spots.king': '👑 POOL-KÖNIG! +{pts}',
  'dt.spots.nextOrder': 'Nächste Runde: Triff die Spots so, wie sie leuchten',
  'dt.spots.nextTimed': 'Nächste Runde: alle vier Spots in {sec} s',
  'dt.spots.timeUp': 'Zeit um. Alle Spots sind wieder offen',
  'dt.knock.chaos': '💥 GARTENCHAOS! +{pts}',
  'dt.shout.1': 'Meine Zwerge! Das sind Sammlerstücke!',
  'dt.shout.2': 'Das hab ich gehört! Das war mein guter Blumentopf!',
  'dt.shout.3': 'Heb das auf! Und den Flamingo auch!',
  'dt.shout.chaos': 'ALLES! Du hast ALLES umgeworfen!',
  'dt.dog.banner': '🐕 FANG DEN HUND!',
  'dt.dog.title': 'ZWERGENDIEB',
  'dt.dog.text': 'Da kommt was durch den Zaun …',
  'dt.dog.steal': 'Er hat einen Zwerg! Fahr nah ran und fang ihn',
  'dt.dog.caught': '🐕 BRAVER HUND! +{pts}',
  'dt.dog.doneTitle': 'BRAVER HUND!',
  'dt.dog.doneText': 'Zwerg gerettet. Er bleibt und schaut dir zu',
  'dt.dog.doneAgain': 'Wieder gefangen. Er liebt dieses Spiel',
  'dt.dog.goneTitle': 'ENTWISCHT!',
  'dt.dog.goneText': 'So ein Grinsen. Der kommt wieder',
  'dt.quake.banner': '🌋 REITE DAS BEBEN!',
  'dt.quake.title': 'ERDBEBEN',
  'dt.quake.text': 'Ab in den Pool! Erwisch die leuchtende Welle und pumpe darauf',
  'dt.quake.ride': '🌋 BEBENRITT +{pts}',
  'dt.quake.pump': '🌊 BEBEN-PUMP +{pts}',
  'dt.quake.doneTitle': 'BEBENREITER!',
  'dt.quake.doneText': 'Du hast ein Erdbeben gesurft',
  'dt.quake.goneTitle': 'ALLES RUHIG',
  'dt.quake.goneText': 'Nächstes Mal in den Pool, wenn es wackelt',
  'dt.ufo.banner': '🛸 AB INS LICHT!',
  'dt.ufo.title': 'NÄCHTLICHER BESUCH',
  'dt.ufo.text': 'Fahr 6 Sekunden im Lichtkegel',
  'dt.ufo.done': '🛸 UNHEIMLICHE BEGEGNUNG! +{pts}',
  'dt.ufo.doneTitle': 'SIE MÖGEN DICH!',
  'dt.ufo.doneText': 'Du fühlst dich seltsam leicht. Spring!',
  'dt.ufo.goneTitle': 'WEG',
  'dt.ufo.goneText': 'Das glaubt dir keiner',
  'dt.sprinkler.banner': '💦 FAHR DURCHS WASSER!',
  'dt.sprinkler.title': 'RASENSPRENGER',
  'dt.sprinkler.text': 'Mr. Henderson hat ihn angestellt. Kühl dich ab!',
  'dt.sprinkler.wet': '💦 ERFRISCHT +{pts}',
  'dt.sprinkler.doneTitle': 'SCHÖN KÜHL',
  'dt.sprinkler.doneText': 'Das sollte eigentlich eine Strafe sein',
  'dt.sprinkler.goneTitle': 'NOCH TROCKEN',
  'dt.sprinkler.goneText': 'Der Rasen sagt danke',

  'pacifica.bigSwellIncoming': '🌊 BIG SWELL KOMMT! AB AN DIE LIPPE!',
  'pacifica.barrelStunt': '🌊 PACIFIC BARREL',
  'pacifica.tileSlash': '🌊 FLIESEN-SLASH',
  'pacifica.poolTransfer': '🌊 POOL-TRANSFER',
  'pacifica.crowdHype': '🙌 BOARDWALK-JUBEL!',

  // AFTER HOURS: 5-Star Park-Verbot (Issue #38)
  'wanted.outlawBadge': '🚨 OUTLAW 2.5×',
  'wanted.bustedLabel': 'BUSTED',
  'wanted.bustedBanner': '🚨 BUSTED!',
  'wanted.bustedToast': '🚨 BUSTED! Security hat deine Combo gecleart — pushe & fahr weiter!',
  'wanted.signKnockedToast': '🚫 SCHILD UMGEMÄHT ({count}/{total})! PARK-VERBOT!',
  'wanted.star1Toast': '★☆☆☆☆ 1★ ORDNUNGSAMT-STREIFE — WEICH DER TASCHENLAMPE AUS!',
  'wanted.star2Toast': '★★☆☆☆ 2★ SEGWAY-SECURITY VERFOLGT DICH!',
  'wanted.star3Toast': '★★★☆☆ 3★ POLIZEI-DROHNE — 2.5× OUTLAW-SPOTLIGHT AKTIV!',
  'wanted.star4Toast': '★★★★☆ 4★ MUC HELI-SUCHSCHEINWERFER!',
  'wanted.star5Toast': "★★★★★ 5★ MAX HEAT! AB INS BAYERN PAY'N'SPRAY!",
  'wanted.sprayEscapeBanner': '🎨 SPRAYED! +{pts} PTS',
  'wanted.sprayEscapeToast': '🎨 SPRAYED & VERFOLGER ABGEHÄNGT! +{pts} PTS',
  'wanted.daylightEscapeBanner': '☀️ DAYLIGHT ESCAPE! +1.000 PTS',
  'wanted.daylightEscapeToast': '☀️ DAYLIGHT ESCAPE! +1.000 PTS — Sonnenaufgang rettet dich!',

  // Unlockable Surfskate Boards (Issue #45)
  'board.the_spiral.tagline': 'Ausgewogener Allrounder • Warmes Holz-Setup',
  'board.isar_swallowtail.tagline': 'Wendiger Carver • Retro Swallowtail',
  'board.sunset_cruiser.tagline': 'High-Speed Flow • Miami Sunset Pintail',
  'board.golden_pretzel.tagline': 'Pro-Legende • Gebürstetes Gold & Gold-Trail',
  'board.statCarve': 'CARVE',
  'board.statSpeed': 'SPEED',
  'board.statPop': 'POP',
  'board.unlockSwallowtail': '🔒 LVL 2 (3 MISSIONEN)',
  'board.unlockSunset': '🔒 LVL 3 (6 MISSIONEN)',
  'board.unlockGolden': '🔒 LVL 4 / 25.000 PKT',
  'board.lockedFallbackToast': '🔒 {locked} gesperrt — fährst {active}',
  'board.unlockedToast': '🛹 NEUES BOARD FREIGESCHALTET: {board}!',
};

const TRANSLATIONS: Record<Language, Record<TranslationKey, string>> = {
  en: EN_TRANSLATIONS,
  de: DE_TRANSLATIONS,
};

function detectInitialLang(): Language {
  // 1. URL query param ?lang=de or ?lang=en
  try {
    if (typeof window !== 'undefined' && window.location) {
      const param = new URLSearchParams(window.location.search).get('lang')?.toLowerCase();
      if (param === 'de' || param === 'en') {
        return param;
      }
    }
  } catch {
    // ignore URL errors
  }

  // 2. Persisted user preference in localStorage
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(STORAGE_KEY)?.toLowerCase();
      if (saved === 'de' || saved === 'en') {
        return saved;
      }
    }
  } catch {
    // ignore storage errors
  }

  // 3. Browser language detection
  try {
    if (typeof navigator !== 'undefined') {
      const browserLang = (navigator.languages?.[0] || navigator.language || '').toLowerCase();
      if (browserLang.startsWith('de')) {
        return 'de';
      }
    }
  } catch {
    // ignore navigator errors
  }

  return 'en';
}

let currentLang: Language = detectInitialLang();
const listeners = new Set<(lang: Language) => void>();

if (typeof document !== 'undefined' && document.documentElement) {
  document.documentElement.lang = currentLang;
}

export function getLang(): Language {
  return currentLang;
}

export function setLang(lang: Language): void {
  const changed = currentLang !== lang;
  currentLang = lang;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, lang);
    }
  } catch {
    // ignore storage errors
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = lang;
  }
  if (typeof document !== 'undefined') {
    applyDomTranslations(document);
  }
  if (changed) {
    for (const cb of listeners) {
      try {
        cb(lang);
      } catch (err) {
        console.error('i18n listener error:', err);
      }
    }
  }
}

export function toggleLang(): Language {
  const next: Language = currentLang === 'de' ? 'en' : 'de';
  setLang(next);
  return next;
}

export function onLangChange(cb: (lang: Language) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function formatNum(n: number): string {
  return n.toLocaleString(currentLang === 'de' ? 'de-DE' : 'en-US');
}

export function t(key: TranslationKey, vars?: Record<string, string | number>): string {
  const dict = TRANSLATIONS[currentLang] || TRANSLATIONS.en;
  let str = dict[key] ?? TRANSLATIONS.en[key] ?? String(key);
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      str = str.split(`{${k}}`).join(String(v));
    }
  }
  return str;
}

export function applyDomTranslations(root: ParentNode = document): void {
  if (typeof document === 'undefined' || !root) return;

  if (root === document) {
    document.documentElement.lang = currentLang;
    document.title = t('app.title');
  }

  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n') as TranslationKey | null;
    if (key) el.textContent = t(key);
  });

  root.querySelectorAll<HTMLElement>('[data-i18n-html]').forEach((el) => {
    const key = el.getAttribute('data-i18n-html') as TranslationKey | null;
    if (key) el.innerHTML = t(key);
  });

  root.querySelectorAll<HTMLElement>('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder') as TranslationKey | null;
    if (key) el.setAttribute('placeholder', t(key));
  });

  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title') as TranslationKey | null;
    if (key) el.setAttribute('title', t(key));
  });

  root.querySelectorAll<HTMLElement>('[data-lang-only]').forEach((el) => {
    const targetLang = el.getAttribute('data-lang-only');
    el.classList.toggle('hidden', targetLang !== currentLang);
  });
}
