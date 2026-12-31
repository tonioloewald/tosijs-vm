# Security

tosijs-vm runs programs that someone else wrote, and has to assume they are hostile. A program that gets past
one of its limits is a security bug, whatever the program was written to do.

## Report a weakness

**Please don't open a public issue.** Use
[a private report](https://github.com/tonioloewald/tosijs-vm/security/advisories/new), which only the
maintainer can read. Send the smallest program you have that shows it, the options you ran it with, and the
engine (Node, Bun or a browser) and its version. If you are not sure it is a weakness, report it anyway.

The project has one maintainer, Tonio Loewald. Expect a first answer within a week. We agree with you on when
to publish, the fix comes with a changelog entry that says what was wrong, and you are credited if you want to be.

The VM came from [tjs-lang](https://github.com/tonioloewald/tjs-lang), and much of the code is the same.
Report a weakness in either one here; we check both.

## What counts

- **Confinement:** a program reaches something its host didn't pass it: a global, a prototype, the network, the
  file system, or an object of the host's rather than a copy.
- **Memory:** a program holds more than its host allowed for. `maxHeapBytes` is an estimate, and
  [the guide](https://github.com/tonioloewald/tosijs-vm/blob/main/docs/vm-budgets.md) says how much room to leave
  above it. A program that needs more than that is a bug of ours.
- **Ending:** a run doesn't end, or a small program with the default options holds the host for minutes.
- **What crosses:** a value gets in or out without the checks and the limits set for it, or a getter in it
  is run.
- **Our package:** anything in how it is built or published that would let someone else change it.

**What doesn't:** what an atom or a capability of the host's own does with a call it allows; and a slow run whose
fuel the host chose. Fuel limits steps, not time, so run other people's programs where you can end them.

## Versions

Fixes go into the newest release. For now that is a release candidate, `npm install tosijs-vm@rc`: try it, and
wait for 0.1.0 before you rely on it.

## How we test it

This is defensive work, on our own code. We write programs meant to break out of the VM, exhaust it or stall it,
and run them against our own copies of it, on our own machines. What we learn becomes a test:

- **Every weakness gets a test that failed before its fix.** Many are named for the promise they hold, such as
  [`membrane-doors`](https://github.com/tonioloewald/tosijs-vm/blob/main/src/vm/membrane-doors.test.ts) and
  [`hostile-pace`](https://github.com/tonioloewald/tosijs-vm/blob/main/src/vm/hostile-pace.test.ts).
- **[Programs made at random](https://github.com/tonioloewald/tosijs-vm/blob/main/src/vm/guest-fuzz.test.ts)**
  look for what nobody thought of.
- **Lists that tests enforce:** a new method, native call or collection in the VM fails the suite until someone
  says why it is safe.
- **Before each release, independent reviewers try to break it.** Most are AI models, told to disprove each
  other's findings. A person decides what is released.
- **No dependencies, no `eval`, no `new Function`:** tests check all three.
- **Publishing:** releases go through npm's trusted publishing, with no stored token, and each is approved by hand.

If you test it too, use your own copy. Please don't attack [vm.tosijs.net](https://vm.tosijs.net), npm, GitHub or
anyone who uses the package.

## What we keep quiet, and for how long

This repository is public, so an unfixed weakness isn't described in its commits, issues or tests. It is once the
fix is released.
