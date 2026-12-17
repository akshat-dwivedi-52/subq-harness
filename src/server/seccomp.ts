// A seccomp filter for the sandbox when a program may READ the computer's files (sandbox.ts, `files: true`).
//
// Why it is needed: a read-only mount keeps a program from CHANGING a file, but not from TALKING to a program that is running as the same user. A Unix socket on a read-only mount can still
// be connected to (the kernel only refuses a write to a file, regular, directory or link; a socket is none of those), so with the files of the computer in view a program could reach the
// gpg-agent, a Docker or D-Bus socket, a tmux server or an SSH ControlMaster in the person's home folder, and from there do anything those can do. A network namespace does not help: pathname
// sockets live in the file system, not in the network. So two things are refused with EPERM:
//   - `socket(AF_UNIX, ...)`: with no Unix socket there is nothing to `connect` with (`socketpair` stays allowed: it cannot reach anything outside), and
//   - `io_uring_setup/enter/register`: io_uring can open and connect sockets itself (IORING_OP_SOCKET, since Linux 5.19), behind the back of the `socket` rule.
// A call from another architecture than the one the filter was written for (a 32-bit call on a 64-bit kernel, the x32 ABI) is killed: it would use other syscall numbers, and the rules
// above would not see it.
//
// The program is classic BPF in the format bubblewrap's `--seccomp FD` reads (an array of `struct sock_filter`, 8 bytes each, little-endian). Only x86-64 and arm64 are written out; on another
// CPU `seccompFilter()` returns undefined and the caller does not offer file access.
const BPF_LD_W_ABS = 0x20; // A = 32 bits of seccomp_data at k
const BPF_JMP_JEQ_K = 0x15; // if A == k jump jt else jf
const BPF_JMP_JSET_K = 0x45; // if A & k jump jt else jf
const BPF_RET_K = 0x06;

// struct seccomp_data { int nr; __u32 arch; __u64 instruction_pointer; __u64 args[6]; }
const OFFSET_NR = 0;
const OFFSET_ARCH = 4;
const OFFSET_ARG0_LOW = 16; // little-endian: the low half of args[0] is first

const RET_ALLOW = 0x7fff0000;
const RET_KILL_PROCESS = 0x80000000;
const RET_ERRNO = 0x00050000;
const EPERM = 1;
const AF_UNIX = 1;
const X32_SYSCALL_BIT = 0x40000000;

interface Arch {
  /** AUDIT_ARCH_* of the CPU the filter is for. */
  audit: number;
  socket: number;
  /** Set on the x86-64 kernel's second, x32 numbering of the same syscalls. */
  x32: boolean;
}
// io_uring_setup, io_uring_enter and io_uring_register have the same numbers on both (the unified table)
const IO_URING = [425, 426, 427];
const ARCHES: Record<string, Arch> = {
  x64: { audit: 0xc000003e, socket: 41, x32: true },
  arm64: { audit: 0xc00000b7, socket: 198, x32: false },
};

type Item =
  | { label: string }
  | { op: "ld"; k: number }
  | { op: "jeq" | "jset"; k: number; yes: string; no: string }
  | { op: "ret"; k: number };

/** Writes the program with labels and works out the jumps. Exported for the tests, which run the result against made-up syscalls. */
export function assemble(items: readonly Item[]): Buffer {
  const at = new Map<string, number>();
  let n = 0;
  for (const item of items) {
    if ("label" in item) at.set(item.label, n);
    else n++;
  }
  const out = Buffer.alloc(n * 8);
  let i = 0;
  const jump = (label: string): number => {
    const to = at.get(label);
    if (to === undefined) throw new Error(`seccomp: no label ${label}`);
    const distance = to - (i + 1);
    if (distance < 0 || distance > 255)
      throw new Error(`seccomp: jump to ${label} is ${distance} away`);
    return distance;
  };
  for (const item of items) {
    if ("label" in item) continue;
    let code: number;
    let jt = 0;
    let jf = 0;
    if (item.op === "ld") code = BPF_LD_W_ABS;
    else if (item.op === "ret") code = BPF_RET_K;
    else {
      code = item.op === "jeq" ? BPF_JMP_JEQ_K : BPF_JMP_JSET_K;
      jt = jump(item.yes);
      jf = jump(item.no);
    }
    out.writeUInt16LE(code, i * 8);
    out.writeUInt8(jt, i * 8 + 2);
    out.writeUInt8(jf, i * 8 + 3);
    out.writeUInt32LE(item.k >>> 0, i * 8 + 4);
    i++;
  }
  return out;
}

/** The filter for a CPU (`process.arch` names: "x64", "arm64"), or undefined where it is not written. */
export function seccompFilter(arch: string = process.arch): Buffer | undefined {
  const a = ARCHES[arch];
  if (!a) return undefined;
  return assemble([
    { op: "ld", k: OFFSET_ARCH },
    { op: "jeq", k: a.audit, yes: "arch ok", no: "kill" },
    { label: "arch ok" },
    { op: "ld", k: OFFSET_NR },
    ...(a.x32
      ? ([
          { op: "jset", k: X32_SYSCALL_BIT, yes: "kill", no: "numbering ok" },
          { label: "numbering ok" },
        ] as const)
      : []),
    { op: "jeq", k: a.socket, yes: "socket", no: "not socket" },
    { label: "not socket" },
    { op: "jeq", k: IO_URING[0] as number, yes: "refuse", no: "not setup" },
    { label: "not setup" },
    { op: "jeq", k: IO_URING[1] as number, yes: "refuse", no: "not enter" },
    { label: "not enter" },
    { op: "jeq", k: IO_URING[2] as number, yes: "refuse", no: "allow" },
    { label: "socket" },
    { op: "ld", k: OFFSET_ARG0_LOW },
    { op: "jeq", k: AF_UNIX, yes: "refuse", no: "allow" },
    { label: "allow" },
    { op: "ret", k: RET_ALLOW },
    { label: "refuse" },
    { op: "ret", k: RET_ERRNO | EPERM },
    { label: "kill" },
    { op: "ret", k: RET_KILL_PROCESS },
  ]);
}

export const SECCOMP_RESULT = {
  allow: RET_ALLOW,
  refuse: RET_ERRNO | EPERM,
  kill: RET_KILL_PROCESS,
} as const;

/** Runs a program on one made-up syscall, the way the kernel would (the four instructions it uses), and says what it returns. For the tests. */
export function runFilter(
  program: Buffer,
  call: { arch: number; nr: number; arg0?: number },
): number {
  const data = Buffer.alloc(64);
  data.writeInt32LE(call.nr, OFFSET_NR);
  data.writeUInt32LE(call.arch >>> 0, OFFSET_ARCH);
  data.writeUInt32LE((call.arg0 ?? 0) >>> 0, OFFSET_ARG0_LOW);
  let acc = 0;
  for (let pc = 0; pc < program.length / 8; pc++) {
    const code = program.readUInt16LE(pc * 8);
    const jt = program.readUInt8(pc * 8 + 2);
    const jf = program.readUInt8(pc * 8 + 3);
    const k = program.readUInt32LE(pc * 8 + 4);
    if (code === BPF_LD_W_ABS) acc = data.readUInt32LE(k);
    else if (code === BPF_JMP_JEQ_K) pc += acc === k ? jt : jf;
    else if (code === BPF_JMP_JSET_K) pc += (acc & k) !== 0 ? jt : jf;
    else if (code === BPF_RET_K) return k;
    else throw new Error(`seccomp: unknown instruction ${code}`);
  }
  throw new Error("seccomp: the program ran off its end");
}

export const SECCOMP_ARCHES = ARCHES;
