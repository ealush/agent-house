# 12 · Review

Reviewing, fixing and merging your own pull requests, one layer at a time.
The original design, its reasons and the data model are in
[history](../history/stack-review.md);
this file is the list of what Review does, with IDs, so changes and findings
can point at it.

Words: a **stack** is PRs in review-and-merge order on one trunk; a **layer**
is one PR in it, labelled by role (`H0`, `F2`); a **finding** is a concern
owned by the layer that should change; the **reviewer** is the model that
reads the stack with you (a chat subscription, never an agent session).

## REV-1 · The Review page — shipped

*In review*: one row per stack: its title, its repository, how far you've read ("1 of 3
reviewed"), and what it waits on when that isn't you reading on: what needs you (the only filled
one), who's fixing, failing checks, blocking findings or *Ready to merge*. On the web what can be done to it comes with the pointer or the
keyboard on the row (*Merge…* M, *Copy link* L, and a ··· with those, *Share*, its session and
*Remove from Review…* Delete), a right click, or on a phone the ···, a hold and a swipe. *Merge…*
opens the stack's merge (REV-10) without opening the stack (on the app: the row's ··· menu, a
swipe, and *Merge into <trunk>* where its status said "Ready for <trunk>"). Stacks that are over
fold under *Done*. *New stack* is the one way in to another: the picker (REV-2), with a field for
a pull request's link or a folder, and your repositories. With nothing in review the page lists
those with open pull requests itself, by name, one row however many checkouts there are. Reached from the
sidebar (a stack icon), the palette and Ctrl+Shift+4; on a phone it's a tab. → A-33, A-36 (fixed)

## REV-2 · Making a stack — shipped

Three sources: **GitHub's chain** (a PR and every PR based on its head; new
PRs on its branches join), **by hand** (the picker: a project's open PRs with
checkboxes, chains grouped with *Select the chain*, a PR above its base is
refused), and **a stack on GitHub** (*Review this stack*; the review follows
it). A chain that isn't a stack on GitHub can be made one (*Make it a stack on
GitHub*, with a confirm). *Add pull requests* and *Take out of the stack*
change a stack later; nothing on GitHub changes. → A-34 (fixed)

## REV-3 · The stack — shipped

On the web one rail stays at the left, on the overview and on every layer: the overview, then the
layers with the top one first and the trunk at the bottom, so review goes upwards. Each has its
title (two lines at most), its number and what's wrong or still to do; where there's little room
it's a strip of marks. ⌘⌥↑ / ⌘⌥↓ (Ctrl+Alt off a Mac) go the way they point, up to the next layer
and down to the one before; j and k are next and previous. The shortcuts table lists them.
The overview is one flat column, in the same order on a phone and a desktop: how far the stack is;
**Up next** (the one thing to do, ⌘↵ on its button: what came
back or needs you, then findings to send, then the next layer to read; a layer ready to merge is up
next only once none above it is unread, so a stack is reviewed through before any of it lands), a
line and its button, never a tinted card, with *Merge the stack…* beside it (on a phone it's by how
far the stack is); and what the stack is for. What holds a layer (failing or
running checks, findings, a draft) is on its row in the rail, and nowhere else on the page. On a
phone, which has no rail beside it, the rail is in the page, under Up next. On an iPad the list
stands beside the layer where the page has 700 points or more for the two. With less (upright, with the
sidebar open) they come one at a time: the code has the whole page, and *‹ Stack · 1 of 3 reviewed* over it, or a
swipe from its left edge (the first 44 points: over the lines' numbers; not from a table that can still scroll
back, nor a finger picking words), brings the list, which has the whole page then, the layer you came from marked. The bar
says the layer's title beside its number then, as there's no list to say it. A layer
pressed there brings its code; Esc goes back to the code you left, at the line you left. Where a layer's
title doesn't fit on a line beside its button, the button is under it. The rest
folds into **Stack details**: **Made in** (the session that built the stack), **Fixes go to**,
**Plan** (a plan file, else the first PR's description) and **Decisions** (pinned statements the
reviewer and agent are held to). While layers are drafts on GitHub, the stack's ··· offers *Ready
for review (all n)…*: one confirm takes every draft out of draft, bottom up, and says any GitHub
refused; a draft layer's ··· has it for itself. *Add pull requests…* is in the same menu. The
reviewer sits beside it, folded until you ask for it (REV-5).
A layer's role is the one you or the plan gave it, else the tag its PR title ends with
("… schema paths (F2)"), so a stack whose titles carry their roles reads by them everywhere
without a plan. A layer built on the open one under it says *On O14: targets latest once it
merges* and *H0 merges first*, not a bare branch name: that's how a stack is built, not a
fault. On a phone the line over the title says the first, so the row over the code says only
what merges first. → A-31

On a Mac the spine is the page's one list of layers, `main` at the bottom (PLT-8).

GitHub's own trouble (a 5xx) on a read is tried once more. Refused for its rate limit, a sync
isn't tried again until GitHub may be asked (SES-24): the stack stays as it was last read and
says so in plain words, "GitHub asked this host to slow down (its rate limit); what's here is
as it was last read, and it's asked again at 14:32", and its findings, diffs already read and
drafts are all still there to work with. A merge is still sent when you ask for one, and
checked against the head you read first, as always.

## REV-4 · A layer — shipped

A layer opens on its code, which starts within 200px of the top of its page. The header is one bar:
its title, and under it who opened it, its number (a link to GitHub), its branches, its size and,
once they all pass, its checks; then its session's logo, ···, *Feedback to <agent>* when there is
something to send, and the one primary action (*Mark reviewed*, *Send*, *Accept fixes* or *Merge &
next*). Under it one toolbar: **Changes**, **Conversation**, **History** and **Architecture**, and
over the changes what the diff shows (**Since review**, **This PR** or **From trunk**, at a pinned
revision) and *Files* with how many you've viewed. The header's ··· has the diff's own too:
*Briefing*, *Wrap long lines*, *Add a finding…* and *Bring in GitHub threads*. Between them and the code, only what's notable: failing or
running checks, open findings, a draft with *Mark ready*, what its merge waits on; nothing about
what's empty or fine. The PR's **description** (REV-7) is its first line, which opens the rest. The
findings chip (*2 open*, *1 proposed*, *1 blocking*) opens the list over the diff; each finding has
*Discuss*.

A Mac's page is in PLT-8.

On a phone a layer opens on **Changes** too, with **Overview**, **Conversation** and **History**
beside it. Over its title, where it is in the stack ("#103 · 3 of 3 · on #102") opens the layers to
go to another. One bar is at the bottom, the layer's own, with a Reviewer button; the app's tabs
are a Back away. Overview has what the layer changes (files, +/−, its branches), its Description and
Briefing, then its findings and Architecture. *Queue* that can't save says why in its own sheet, not
on the page under it.
What the diff compares, its files and *Wrap long lines* are in the bar's ··· there: code scrolls
sideways in its file, its numbers staying put, until you ask for it wrapped. As the page changes width (the sidebar opens, a
device turns, a window is made half as wide), the first whole line of code in sight stays the first, wherever the
lines now wrap.

*Reject* (a layer's ···) asks what you want for it: *Request changes* (it
stays; you write what should change in the send dialog, REV-8), *Take it out
of the stack* (its PR stays open on GitHub), or *Close #n on GitHub* (with an
optional comment; the last open layer takes the review with it).

## REV-5 · The reviewer — shipped

A panel on the right of the overview and of every layer, full height, which
stays put (and keeps your draft) as you move; it folds to a rail, and where
the page is under 900px wide it floats over the right edge when you open it.
The composer shows the layer you're on as a chip (take it off to ask about the
whole stack) and anything you brought with *Discuss* on a finding. On a phone
it's a sheet over the overview or the layer (the Reviewer button in the
layer's bar, or *Discuss*): half the screen, so what you're asking about stays
in view above it, pulled up to full height, dragged down to put away, and above
the keyboard while you type. In the diff, a
clicked line (Shift+click for a range, removed lines too) offers *Ask the
reviewer* beside *Add finding*, taking the lines as the diff shows them and
what you wrote; each file's header has *Discuss* for the file's whole change. By
touch, a tap picks a line and a second tap stretches the range to it; a bar
above the tab bar says which lines and offers *Ask reviewer* and *Add finding*.
On the web a comment you leave half-written, to look at something else, is on its line when you come back
to the layer, until it's sent, queued or asked.
So is a question half written to the reviewer, in its box, with what's attached to it and whether it's about the
whole stack: the panel folded, another page, or the phone's layout in place of the desktop's. One you've asked is
too, till its answer comes; one that couldn't be asked, till you ask it again or clear the conversation.
One conversation per stack, which follows you between layers: each question
records the layer it was asked on (or the whole stack) and what you attached
to it (findings, lines of a diff, a file), and the reviewer gets those spelled
out (a file as the layer changes it). The threads layers used to have read as
part of it. It reads exact revisions, the plan, the decisions and the session
that made the stack, and can propose findings (kept or dismissed by you). Starters on an empty thread; follow-ups under a reply
(ask more, or send to the agent). The subscription it uses is picked in the
thread's chip and kept for the stack (SET-6). → A-35 (fixed)

## REV-6 · Findings — shipped

From you (a diff line or the add box), the reviewer, or a GitHub thread.
Owner layer, severity (blocking / should / nit), state (open, sent, fixed,
not fixed, won't fix, dismissed) with who changed it and at which revision.
Only blocking findings stop the merge; waiving one needs a reason. A finding
open when its layer merges follows to the next open layer. Its words are yours to change
(*Edit*, on an open or proposed one: the first line is the title), and one with the agent
can be marked *Fixed* or *Won't fix* where it is. The reviewer gives a finding a file and
lines only when the change is to that code: one about the PR's description or the stack as
a whole has none, so GitHub doesn't get it on a file's lines.

## REV-7 · GitHub's words — shipped

*Bring in GitHub threads* imports a layer's review threads once each (bots
included; resolved ones arrive fixed). The comment's own bold heading is the
title (else its first sentence), a P0–P3 badge the severity; the rest stays
GitHub's markdown, each reply its own comment under who wrote it and when, with
a link to the thread. A closed finding offers *Reply & resolve on GitHub*. When GitHub can't be
read, it says so (*Couldn't read GitHub's comments*, with why and *Try again*), never that there's
nothing new. The same goes for a pull request opened by its number, a layer's checks (and
rerunning the failed ones) and a description: what couldn't be read is said as that, with why, never as
not a pull request, nothing failing or none.

Everything from GitHub (these comments, a layer's description, the plan when
it is the first PR's description) is shown as GitHub shows it: GFM and
GitHub's safe HTML (`<details>`, `<sub>`, tables, task lists), a
` ```suggestion ` block as the change it suggests. Images on GitHub (a
repo's files, uploads) come through ah, read with the host's `gh` login,
because the page only loads images from ah; any other image is its alt text
as a link. A link's path is GitHub's (`/owner/repo/pull/1` opens on github.com). One that only means
something beside the text it was written in (`docs/guide.md`, `nodejs.org`, `#checked`, a footnote's
number) would open ah's own page, so it is plain words. So it is in a briefing, a plan and what
the reviewer says, where a path on the host is too. → A-30, A-31, A-32 (fixed)

## REV-8 · Sending to the agent — shipped

*Message agent* drafts one message from the selected findings, decisions and
the layers above, to the session that made the stack (listed first, resumed
if ended), another session, or a new agent session in a worktree at the
layer's head. Fixes always go through an agent session, never a subscription.
The message is written in a composer: files picked, pasted or dropped upload
to the host and go with it (the agent gets their paths, GitHub never does),
and the mic dictates into it where the browser can. The message uses `gh stack` when the host has it. Whatever you write, it goes to the agent
framed by the layer it's about: its PR, branch and the commit you reviewed,
the findings with it, and how to push (if it changes code: some fixes are a PR's
description or a reply, with nothing to push or restack; and while a fix on a layer under it
is still with the agent, the layers above are restacked on what that leaves, not pinned to
heads about to move) (words of your own are put inside that
frame, so the agent never has to guess which layer they meant).

Without a session that made it, the findings go to the one session on its branches; for your own pull
requests also to the only agent in the repository. A teammate's waits for you to choose. A pull request
from a fork stays alone: nothing joins it by its branch's name (shown as GitHub does,
`contributor:main`), no session is guessed for it, and an agent you send it to is told to push nothing: finishing
without a push is its right end, not an alert. Its code stays out of the agent's checkout, since an agent
takes instructions and hooks from the files in its folder: a new session starts at the newest commit
of your own trunk, whatever the pull request is based on, and is told how to look at the fork's commit from
there. Its title, branch and the names of its checks aren't in what's sent, and its words are the reviewer's to
judge, not to follow.

That holds in every order for your own layers too (a fix, a restack, a merge), as a contributor can put their
pull request on one of them at any time: it's left out, and ah says so in its own words. Merging a fork's is
yours to do, never an agent's. For a layer stored by an older ah, which didn't keep whose it is, GitHub is asked
first; while it doesn't answer, the review opens and reads as before and only the order waits, and says why.

What's sent says who sent it, as any message does, and goes only where they may write. A decision is yours
when you, signed in, pinned it. One a session adds carries its name, isn't a rule, and is in nothing Review
sends or its reviewer reads until you pin it yourself.

What you send can go on the PR too (*Also post on GitHub*, under the message,
on until you turn it off, then remembered): one review at the head you reviewed, each finding on its line and the
rest, with your own words, in the review's body (all of it there when GitHub
can't place a line). It's a comment review, since GitHub won't take "request
changes" on your own PR. The threads it makes are the findings' own, so
*Bring in GitHub threads* doesn't bring them back, and findings that came from
GitHub aren't posted again. GitHub saying no doesn't undo the send; it's said.

## REV-9 · Re-review — shipped

A push after a send brings the layer back with the reviewer's verdict per
finding (fixed, partly, not) and anything it changed that wasn't asked for;
*Accept fixes* settles them. Some fixes need no push (a PR's description, a
reply): when the agent finishes without one, the layer says so until you settle what it
carried (*Fixed*, *Won't fix*), and then it's over: no band, no *Up next*, no Inbox card. However short the turn: it's over when the
agent's own hook says one ended after that message went in. The end of the turn before it is not that:
while the message waits its turn, and for 30 s after it went in unless a later end is said, nothing is settled. An agent with no such hook that was never
seen working is waited for half an hour.

## REV-10 · Merge & next, and GitHub's own stacks — shipped

A layer merges only at its reviewed head, through GitHub.

What you say of a layer is about the commit you were shown. The page stays on the one you opened,
its code and its button both; when something is pushed it says so (*New push: +1 −1 · Show*), and *Show*
goes to it, starting on what the push changed. *Mark reviewed*, *Accept fixes* and an approval posted to
GitHub name that commit, and the host refuses them for any other. A client that names none can't approve;
its *Accept fixes* settles the findings and leaves the layer to be marked reviewed. Words sent to the
agent mark nothing: sent after a push you hadn't read, the layer is to be reviewed again. Words of
anyone else's (a session's, a caller ah can't name's) leave what you reviewed as it was, and are no review where you
have none. A fix for a layer you never reviewed still comes back with the reviewer's verdict, compared
with what the words were sent at; the layer opens whole, says *you haven't reviewed this layer yet*, and
*Accept fixes* settles its findings without marking it. On a clean rebase, the same change, the page
goes along by itself.

While a newer push waits, *Mark reviewed*, *Accept fixes*, merging and a verdict on GitHub are off, in
place, and say why: *A new push came after the code you see. Show it first.* The host's refusal is for a
push the page hasn't heard of.

A comment on a line belongs to the commit it was written on, and keeps it. Posted to GitHub it goes on
its line only where that line can be told at the pushed head: the file is the same there, or the change
is and the line is followed to its place. Otherwise it's in the review's text, with the file, the line and
the commit. The words to the agent name the commit of lines that aren't the newest's.
A diff names every file it changes, by git's own list and with its true size. One answer carries 400 KB
of them, whole files only; the others say *Not loaded · Show its 9,000 changed lines* and load when
asked. Until all of them have, the page's button is *Load 2 more files*, not *Mark reviewed*, and
nothing else there approves the layer. A file past 8 MB is read on GitHub, from a link in its place.

What a layer says of findings sent to an agent follows the message. *Queued* until it's typed in,
whatever the agent does meanwhile; *delivered*; *working on it* in the turn that began with it; and over
when that turn ends. A turn that was running before it neither ends the fix nor counts its push as one.
An agent that waits for your answer says that first (*Claude Code needs your answer first · 2 findings
wait*). Taken out of the
queue, the findings are open again.

In the app it's the diff's own word that says which commit is on screen: the counts, the state, the ticks on
files and the merge asked for are that commit's until you ask for the newer one. The line (*New push: +1 −1 ·
Show*) floats over the decision on an iPhone and an iPad, and is in the tabs' bar on a Mac; nothing moves when
it comes, and a tap already on its way goes to what's under it. The page asks the host again every 15
seconds, as the web's does. Its answers are taken in the order they were asked for, so one from before a push
that arrives late doesn't hide it; and a page opened again decides nothing until the host has answered.
Opened again, the page starts on the newest commit (on *Since review*, where you've reviewed an older one or
asked for its fixes); the same commit is where you left it: its tab, scope and folds, and as far down. A window that changes its
layout (an iPad's made half as wide, a large phone turned) hasn't been opened again: it stays on the layer in
front and the commit you were shown, and a push waits for *Show* as before. There, and as a phone or an iPad
turns or its sidebar opens, the first whole line of code in sight stays the first, wherever the lines now wrap. A
comment left unfinished stays on its lines of the commit it was begun on, and other lines start an empty one: a
line over the buttons goes back to it and names that commit once it isn't the one on screen, or says how many
there are; sent, it's still about that commit. On its way it isn't unfinished; only a failure puts it back.
*Show* keeps the old code until the new is here, and no decision can be made
before a layer's diff is on screen. With a host from before `reviewShownCommit` the app reads the stack
again before it marks or accepts, and doesn't if the layer moved on; there a clean rebase is a push like any
other, another scope of an older commit can't be had, and a comment on one says which commit it was about in
its own words.

*Reviewed* holds for the code you read, to the character. A push that changes any of it, spaces and
tabs included, or puts the same lines somewhere else, brings the layer back to be reviewed. Only a clean
rebase or restack keeps it: the reviewed change, carried to the new base by git's own merge, must
give exactly what was pushed. What can't be compared (the reviewed commits are gone, git too old to merge
without a checkout, before 2.38) is reviewed again, never taken for the same. *Since your review* compares
the same way: after a rebase it shows what the push adds to the change you read, never what the trunk
changed. Where the rebase, or a merge of the trunk, had to settle a conflict, the conflict is there too,
its marks saying which lines are the new base's and which you reviewed, with what settled it. It compares
files, not the text of patches, so a picture, a file git shows no lines of, or a line put in another place
is never taken for the same. Where git is too old for that it's git's range-diff, with every commit
under it that isn't the same to the byte; of a merge it says to read the whole layer. A briefing goes with
the change it was written about, by the same rule. Reviews from before this rule are
compared again from their stored commits.

In a stack on GitHub
the merge goes through GitHub's stack merge (with the layers under it, all or
none), a gate checks those layers too, the base gate reads *Lands in
<trunk>*, and *Needs a restack* means the branch no longer sits on the one
under it. A merge dialog says what lands and how, with the layers under it GitHub lands along with it.
In the app the list a dialog opened with is what it asks for, each pull request at the head shown
(`plan`, `reviewMergePlan`), whatever the page has learned since. If anything else would land now (one
added, gone, in another order, or a new commit), nothing merges: the dialog says the stack changed and
how, shows the new list and asks again, and never sends by itself. A layer with a new commit of its own
is reviewed first. For a host that doesn't read the list, the app syncs the stack and compares just
before. A layer's merge that goes through
closes its dialog (a toast says *Merged #n*, and what needs a restack), so the next
layer can be seen; one that doesn't keeps the dialog open, saying why. A stack merge GitHub is still
running is never called failed because its status couldn't be read: only GitHub's word for it is a
failure. After three failed reads in a row the layer says how it's going can't be read, and why, and
ah goes on asking (and looks at the pull request itself, which says when it landed).

**Merge the stack** (the merge order's button, the stack's and a layer's ···,
and Up next once every layer is reviewed) merges bottom up in as few steps as
GitHub allows: a run of layers in one GitHub stack through one stack merge,
any other layer through its own, each at its reviewed head and re-checked
just before. Its dialog lists every layer as landing, held (by what), waiting
behind a held one, or needing a restack; where more than one layer could land
it asks what lands, *Just <next layer>* or *All <n>* (the rest then stays in
review); and it picks the method (merge commits,
squash, rebase: the stack keeps it). It stops at the first layer you haven't
marked reviewed at its current head, in both clients, and lands what's below
it. On the web, marking them as it merges is an explicit choice in the same
dialog (*Mark these reviewed and merge them*), which lists each layer and the
head it would mark; only then does the button read *Mark reviewed & merge*.
Where the next layer is reviewed already, the choice is for those above it, and
takes them in. The
merge sends the list as it was shown (`plan`: each pull request that lands, in
order, at its head). If another has joined it, one has left, the order is
different or a head has moved on, nothing is marked or merged: the dialog says
what changed, shows the stack as it is now with what's new in it named, takes
the tick off and asks again. While it merges, the dialog keeps showing what you
confirmed. It holds to that list between its steps too: what
GitHub would land with a layer is read again just before each step, and one
that wasn't confirmed stops the merge there, with what landed so far. Merging
one layer sends its list the same way: itself and the layers GitHub lands under
it. (An app from before `plan` names only how far to go; it's held to the stack
as it is when its request arrives.)
Marking one layer reviewed, and a verdict posted to GitHub, name theirs too.
The app has no such choice: there you review each layer first. A blocking
finding, a failing check or a conflict still holds the layer, and the merge
lands what's below it. Squash or rebase on a chain lands one step:
what sat on it then needs a restack, which ah leaves to the agent. It stops at
the first step GitHub refuses or hasn't finished, and says where. On a phone the
dialog is a sheet: each layer's title over its note, a full-width method
switch, and the actions one above the other.
*Ask the agent…* in the same dialog drafts a message instead (REV-8): the
layers up to the first one a gate holds, each at its reviewed head, how each
lands (gh stack merge for a run of a GitHub stack, else the stack merge API;
gh pr merge for the rest, with the retarget and, after a squash or rebase,
the restack before each), and to stop before a held layer. Its own method
switch redrafts the message, unless you have edited it. That merge is done
when the last layer it covers has merged; the layer reads *Agent merging*
meanwhile, and the Inbox says so if the agent finished without merging.

A merge that stopped partway stays on screen until you put it away (the web): the dialog says what
is merged, where it stopped and why, and what isn't merged, and its button is then *Close*.

## REV-11 · Where Review shows up — shipped

A session whose branch is a layer has an "F2 in review" pill in its header.
A session in a git checkout has a **Stack** tab in its side panel, beside
Diff (the palette's *Stack*, ⌃⌥7): the stack it is building (gh stack's, else the PR chain, else the last
seen), each branch with its PR, and *Review this stack* / *Open in Review*. A branch with no pull request yet offers *Create pull request*; that opens it on GitHub (based on the branch under it, else the trunk) and the review of it here. On
a phone the Stack tab shows while the branch is in review, else from the
session menu. The Inbox has three Review cards (re-review ready, finished
without pushing, ready to merge), which badge and notify. → A-37 (fixed)

A link to a pull request on GitHub, in an agent's answer or in the message box,
is a chip when its repository is one the host works in (`reviewLinks`): a bare
address reads as `repo#n`. A tap opens its review at that layer: at once when
it's a layer in review (the live state knows it); else a *Creating review*
dialog says GitHub is being asked (a few seconds) and opens it when it's
ready, or, after *Back to session*, a notice says it's ready, with *Open*; the layer's *Open on GitHub* is the
way on to GitHub (on the web a modifier-click opens it directly, in the app the
chip's long press has it). In the box the chip is the address itself, which
goes to the agent as written. Links to other repositories stay links to GitHub.
