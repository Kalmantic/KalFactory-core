import Darwin

// The reviewed C boundary validates the complete argv before observing any PID.
// Swift participates in the real executable; no vendor process-table reader runs.
@main
struct ExactOwnedProcessReader {
  static func main() {
    exit(rea_observe(CommandLine.argc, CommandLine.unsafeArgv))
  }
}
