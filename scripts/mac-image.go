package main

// Built inside the pinned go-dmg-writer module to write a catalog directly
// from ZIP entries. This preserves POSIX modes and symlinks on Windows.
import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/jetbrains/go-dmg-writer/internal/gpt"
	"github.com/jetbrains/go-dmg-writer/internal/hfsplus"
	"github.com/jetbrains/go-dmg-writer/internal/udif"
)

type catalog struct {
	entries map[string]*hfsplus.Entry
	input   hfsplus.VolumeInputs
}

func (c *catalog) add(name string, mode fs.FileMode, size uint64, open hfsplus.FileOpener) error {
	if !fs.ValidPath(name) {
		return fmt.Errorf("invalid bundle entry %q", name)
	}
	if _, exists := c.entries[name]; exists {
		if mode.IsDir() {
			return nil
		}
		return fmt.Errorf("duplicate bundle entry %q", name)
	}

	var parent *hfsplus.Entry
	label := "ThiccPackets"
	if name != "." {
		directory := path.Dir(name)
		if c.entries[directory] == nil {
			if err := c.add(directory, fs.ModeDir|0755, 0, nil); err != nil {
				return err
			}
		}
		parent = c.entries[directory]
		if parent.Kind != hfsplus.KindFolder {
			return fmt.Errorf("non-directory parent of %q", name)
		}
		label = path.Base(name)
	}
	hfsName, err := hfsplus.NewName(label)
	if err != nil {
		return err
	}
	stamp := c.input.MacTime
	entry := &hfsplus.Entry{
		Name: hfsName, Mode: uint16(mode.Perm()), OwnerID: 99, GroupID: 99,
		CreateTime: stamp, ContentModTime: stamp, AttributeModTime: stamp, AccessTime: stamp, BackupTime: stamp,
	}
	if parent == nil {
		entry.CNID, entry.ParentCNID = hfsplus.CNIDRootFolder, hfsplus.CNIDRootParent
	} else {
		entry.CNID, entry.ParentCNID = hfsplus.CNIDFirstUser+uint32(len(c.input.Entries))-1, parent.CNID
		parent.Valence++
	}
	switch {
	case mode.IsDir():
		entry.Kind, entry.Mode = hfsplus.KindFolder, entry.Mode|0040000
		if parent != nil {
			parent.SubFolderCount++
		}
	case mode&fs.ModeSymlink != 0:
		input, err := open()
		if err != nil {
			return err
		}
		target, err := io.ReadAll(io.LimitReader(input, 4096))
		input.Close()
		if err != nil || uint64(len(target)) != size {
			return fmt.Errorf("invalid symlink %q", name)
		}
		entry.SymlinkTarget = string(target)
		entry.Kind, entry.Mode = hfsplus.KindSymlink, entry.Mode|0120000
	case mode.IsRegular():
		entry.Kind, entry.Mode = hfsplus.KindFile, entry.Mode|0100000
	default:
		return fmt.Errorf("unsupported mode %s for %q", mode, name)
	}
	if !mode.IsDir() {
		entry.DataLogicalSize = size
		c.input.UserFiles = append(c.input.UserFiles, hfsplus.UserFileInput{Entry: entry, Size: size, Opener: open})
	}
	c.entries[name] = entry
	c.input.Entries = append(c.input.Entries, entry)
	return nil
}

func (c *catalog) importZip(archive *zip.ReadCloser, prefix string, accept func(string) bool) error {
	for _, file := range archive.File {
		name := strings.TrimSuffix(file.Name, "/")
		if !accept(name) {
			continue
		}
		if !fs.ValidPath(name) || strings.ContainsRune(name, '\\') {
			return fmt.Errorf("invalid archive path %q", name)
		}
		if err := c.add(path.Join(prefix, name), file.Mode(), file.UncompressedSize64, file.Open); err != nil {
			return err
		}
	}
	return nil
}

func build(electronZip, applicationZip, output string) error {
	electron, err := zip.OpenReader(electronZip)
	if err != nil {
		return err
	}
	defer electron.Close()
	application, err := zip.OpenReader(applicationZip)
	if err != nil {
		return err
	}
	defer application.Close()
	when := time.Now().UTC()
	c := catalog{entries: map[string]*hfsplus.Entry{}, input: hfsplus.VolumeInputs{MacTime: hfsplus.MacTime(when)}}
	if err := c.add(".", fs.ModeDir|0755, 0, nil); err != nil {
		return err
	}
	const applications = "/Applications"
	if err := c.add("Applications", fs.ModeSymlink|0777, uint64(len(applications)), func() (io.ReadCloser, error) {
		return io.NopCloser(strings.NewReader(applications)), nil
	}); err != nil {
		return err
	}
	if err := c.importZip(application, ".", func(string) bool { return true }); err != nil {
		return err
	}
	const runtime = "ThiccPackets.app/Contents/Frameworks"
	if err := c.importZip(electron, runtime, func(name string) bool {
		return name == "Electron.app" || strings.HasPrefix(name, "Electron.app/")
	}); err != nil {
		return err
	}
	launcher := c.entries["ThiccPackets.app/Contents/MacOS/ThiccPackets"]
	electronBinary := c.entries[runtime+"/Electron.app/Contents/MacOS/Electron"]
	if launcher == nil || launcher.Mode&0111 == 0 || electronBinary == nil || electronBinary.Mode&0111 == 0 {
		return fmt.Errorf("required executable entries are missing or have invalid permissions")
	}
	scratch, err := os.CreateTemp(filepath.Dir(output), "thiccpackets-*.hfs")
	if err != nil {
		return err
	}
	defer os.Remove(scratch.Name())
	defer scratch.Close()
	volumeSize, err := hfsplus.WriteVolume(scratch, &c.input)
	if err != nil {
		return err
	}
	if _, err := scratch.Seek(0, io.SeekStart); err != nil {
		return err
	}
	partition, err := gpt.New(volumeSize, "ThiccPackets", when)
	if err != nil {
		return err
	}
	image, err := os.Create(output + ".tmp")
	if err != nil {
		return err
	}
	defer os.Remove(image.Name())
	input := io.MultiReader(bytes.NewReader(partition.LeadingMap()), io.LimitReader(scratch, int64(volumeSize)),
		bytes.NewReader(partition.TrailingMap()))
	options := udif.Options{VolumeName: "ThiccPackets", Time: when, Compression: udif.CompressionZlib}
	for _, region := range partition.Regions() {
		options.Regions = append(options.Regions, udif.Region{Name: region.Name, Type: region.Type, SectorCount: region.Sectors})
	}
	writeErr := udif.Write(image, input, int64(partition.DiskSize()), options)
	closeErr := image.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(image.Name(), output)
}

func main() {
	if len(os.Args) != 4 {
		fmt.Fprintln(os.Stderr, "Usage: mac-image <electron.zip> <application.zip> <output.dmg>")
		os.Exit(2)
	}
	if err := build(os.Args[1], os.Args[2], os.Args[3]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
