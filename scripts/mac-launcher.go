package main

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

func main() {
	launcher, err := os.Executable()
	if err == nil {
		contents := filepath.Dir(filepath.Dir(launcher))
		resources := filepath.Join(contents, "Resources")
		electron := filepath.Join(contents, "Frameworks", "Electron.app", "Contents", "MacOS", "Electron")
		args := append([]string{electron, filepath.Join(resources, "app.asar")}, os.Args[1:]...)
		err = syscall.Exec(electron, args, os.Environ())
	}
	fmt.Fprintln(os.Stderr, "Could not start ThiccPackets:", err)
	os.Exit(1)
}
