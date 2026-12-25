// The gate measures the process from outside, even while a program is stuck in a loop.
// Only the trusted worker needs FFI. No native calls or flags are given to the program.
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { endianness } from 'node:os';

type Measure = (pid: number) => number | null;

/** The entry of a Linux process's auxiliary vector that says how many bytes a page of memory has (AT_PAGESZ of elf.h). */
const PAGE_SIZE_ENTRY = 6n;

/** How many bytes a page of this machine's memory has, or undefined if the system does not say so: most have 4096, and some of ARM 16384 or 65536. */
function pageBytes(proc: string): number | undefined {
  try {
    const told = readFileSync(`${proc}/self/auxv`);
    const read = endianness() === 'LE' ? told.readBigUInt64LE.bind(told) : told.readBigUInt64BE.bind(told);
    for (let at = 0; at + 16 <= told.length; at += 16) {
      if (read(at) !== PAGE_SIZE_ENTRY) continue;
      const bytes = Number(read(at + 8));
      return bytes >= 4096 && Number.isInteger(Math.log2(bytes)) ? bytes : undefined;
    }
  } catch {
    // It is measured the longer way.
  }
  return undefined;
}

/**
 * What /proc/<pid>/status says, which the system writes out whole for every reading. It is for a system that does not
 * say how large its pages are.
 */
const fromStatus = (proc: string): Measure => (pid) => {
  try {
    const line = /^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`${proc}/${pid}/status`, 'utf8'));
    return line ? Number(line[1]) * 1024 : null;
  } catch {
    return null;
  }
};

/**
 * The second number of /proc/<pid>/statm, which counts the pages a process holds. A child is measured a hundred times a
 * second for as long as it runs, so the file stays open, and each reading of it from its start is a new measurement.
 * An open one is of the process it was opened for, and gives nothing once that has ended, whoever has its number then.
 */
function fromStatm(proc: string, page: number): Measure {
  const text = Buffer.alloc(128);
  let file: number | undefined;
  let of = 0;
  const close = (): void => {
    if (file !== undefined) closeSync(file);
    file = undefined;
  };
  return (pid) => {
    try {
      if (pid !== of) close();
      of = pid;
      file ??= openSync(`${proc}/${pid}/statm`, 'r');
      const pages = Number(text.toString('latin1', 0, readSync(file, text, 0, text.length, 0)).split(' ', 2)[1]);
      return pages > 0 ? pages * page : null;
    } catch {
      close();
      return null;
    }
  };
}

export async function memoryReader(proc: string): Promise<Measure> {
  // Tests can name a missing process table to exercise a host without a memory monitor.
  if (process.platform === 'linux' || proc !== '/proc') {
    const page = pageBytes(proc);
    return page === undefined ? fromStatus(proc) : fromStatm(proc, page);
  }
  if (process.arch !== 'arm64' && process.arch !== 'x64') return () => null;
  if (process.platform === 'darwin') {
    const { dlopen } = await import('node:ffi');
    const { functions } = dlopen('/usr/lib/libproc.dylib', {
      proc_pidinfo: { arguments: ['i32', 'i32', 'u64', 'buffer', 'i32'], return: 'i32' },
    });
    // sys/proc_info.h, PROC_PIDTASKINFO. The second uint64_t is pti_resident_size.
    const info = Buffer.alloc(96);
    return (pid) => functions.proc_pidinfo(pid, 4, 0n, info, info.length) === info.length
      ? Number(info.readBigUInt64LE(8)) : null;
  }
  if (process.platform === 'win32') {
    const { dlopen } = await import('node:ffi');
    const { functions } = dlopen('kernel32.dll', {
      OpenProcess: { arguments: ['u32', 'i32', 'u32'], return: 'pointer' },
      K32GetProcessMemoryInfo: { arguments: ['pointer', 'buffer', 'u32'], return: 'i32' },
      CloseHandle: { arguments: ['pointer'], return: 'i32' },
    });
    // psapi.h, PROCESS_MEMORY_COUNTERS on 64-bit Windows. WorkingSetSize follows
    // two DWORDs and one SIZE_T. Open a non-inheritable handle for each sample.
    const info = Buffer.alloc(72);
    info.writeUInt32LE(info.length);
    return (pid) => {
      const handle = functions.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid);
      if (!handle) return null;
      try {
        return functions.K32GetProcessMemoryInfo(handle, info, info.length)
          ? Number(info.readBigUInt64LE(16)) : null;
      } finally {
        functions.CloseHandle(handle);
      }
    };
  }
  return () => null;
}
