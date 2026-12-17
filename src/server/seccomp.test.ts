import { describe, expect, test } from "bun:test";
import {
  assemble,
  runFilter,
  SECCOMP_ARCHES,
  SECCOMP_RESULT,
  seccompFilter,
} from "./seccomp";

const AF_UNIX = 1;
const AF_INET = 2;
const AF_INET6 = 10;
const AF_NETLINK = 16;

describe("the seccomp filter", () => {
  test("it is written for x86-64 and arm64, and for no other CPU", () => {
    expect(seccompFilter("x64")).toBeDefined();
    expect(seccompFilter("arm64")).toBeDefined();
    expect(seccompFilter("riscv64")).toBeUndefined();
    expect(seccompFilter("ia32")).toBeUndefined();
  });

  test("it is a whole number of 8-byte instructions, small enough for the kernel", () => {
    for (const arch of ["x64", "arm64"]) {
      const program = seccompFilter(arch) as Buffer;
      expect(program.length % 8).toBe(0);
      expect(program.length / 8).toBeLessThan(64);
    }
  });

  for (const arch of ["x64", "arm64"] as const) {
    const a = SECCOMP_ARCHES[arch];
    const program = seccompFilter(arch) as Buffer;
    const call = (nr: number, arg0?: number, archOverride = a.audit) =>
      runFilter(program, { arch: archOverride, nr, arg0 });

    describe(arch, () => {
      test("socket(AF_UNIX) is refused with EPERM: nothing to connect to the person's agents and daemons with", () => {
        expect(call(a.socket, AF_UNIX)).toBe(SECCOMP_RESULT.refuse);
      });

      test("every other kind of socket is left alone (the network namespace is what keeps those from going anywhere)", () => {
        for (const family of [AF_INET, AF_INET6, AF_NETLINK, 0, 17])
          expect(call(a.socket, family)).toBe(SECCOMP_RESULT.allow);
      });

      test("only the low 32 bits of the family count, as in the kernel (high garbage cannot hide AF_UNIX)", () => {
        expect(call(a.socket, AF_UNIX)).toBe(SECCOMP_RESULT.refuse);
        // the register's high half is not part of an int argument; the filter reads the low half only
        expect(call(a.socket, 0x100000000 + AF_INET)).toBe(
          SECCOMP_RESULT.allow,
        );
      });

      test("io_uring is refused: it can open and connect sockets itself, behind the socket rule", () => {
        for (const nr of [425, 426, 427])
          expect(call(nr)).toBe(SECCOMP_RESULT.refuse);
      });

      test("ordinary calls go through (read, write, openat, mmap, execve, clone...)", () => {
        // a few numbers that are none of the refused ones, on both tables
        for (const nr of [0, 1, 2, 3, 9, 56, 59, 202, 257, 435])
          expect(call(nr)).toBe(SECCOMP_RESULT.allow);
      });

      test("a call made for another architecture is killed: its numbers would mean other syscalls", () => {
        expect(call(a.socket, AF_UNIX, 0x40000003)).toBe(SECCOMP_RESULT.kill); // 32-bit x86
        expect(call(0, 0, 0)).toBe(SECCOMP_RESULT.kill);
        const other =
          arch === "x64" ? SECCOMP_ARCHES.arm64 : SECCOMP_ARCHES.x64;
        expect(call(a.socket, AF_INET, other.audit)).toBe(SECCOMP_RESULT.kill);
      });
    });
  }

  test("on x86-64 the x32 numbering (the same calls with bit 30 set) is killed too", () => {
    const x64 = SECCOMP_ARCHES.x64;
    const program = seccompFilter("x64") as Buffer;
    expect(
      runFilter(program, {
        arch: x64.audit,
        nr: 0x40000000 | x64.socket,
        arg0: AF_UNIX,
      }),
    ).toBe(SECCOMP_RESULT.kill);
    expect(runFilter(program, { arch: x64.audit, nr: 0x40000000 | 1 })).toBe(
      SECCOMP_RESULT.kill,
    );
  });

  test("the assembler works out jumps from labels, and refuses a label that does not exist", () => {
    const program = assemble([
      { op: "ld", k: 0 },
      { op: "jeq", k: 7, yes: "seven", no: "other" },
      { label: "seven" },
      { op: "ret", k: 1 },
      { label: "other" },
      { op: "ret", k: 2 },
    ]);
    expect(program.length).toBe(4 * 8);
    expect(() =>
      assemble([{ op: "jeq", k: 1, yes: "nowhere", no: "nowhere" }]),
    ).toThrow("no label");
  });
});
