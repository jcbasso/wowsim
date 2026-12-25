// sheet: prints the final character sheet of each RaidSimRequest file given.
package main

import (
	"fmt"
	"os"

	"github.com/wowsims/forever/sim"
	"github.com/wowsims/forever/sim/core"
	"github.com/wowsims/forever/sim/core/proto"
	"google.golang.org/protobuf/encoding/protojson"
)

func main() {
	sim.RegisterAll()
	for _, f := range os.Args[1:] {
		b, err := os.ReadFile(f)
		if err != nil {
			panic(err)
		}
		r := &proto.RaidSimRequest{}
		if err := (protojson.UnmarshalOptions{DiscardUnknown: true}).Unmarshal(b, r); err != nil {
			panic(err)
		}
		res := core.ComputeStats(&proto.ComputeStatsRequest{Raid: r.Raid, Encounter: r.Encounter})
		if res.ErrorResult != "" {
			panic(res.ErrorResult)
		}
		p := res.RaidStats.Parties[0].Players[0]
		fmt.Println("==", f)
		for i, v := range p.FinalStats.Stats {
			if v != 0 {
				fmt.Printf("%s=%.1f ", proto.Stat(i).String()[4:], v)
			}
		}
		for i, v := range p.FinalStats.PseudoStats {
			if v != 0 {
				fmt.Printf("%s=%.2f ", proto.PseudoStat(i).String()[10:], v)
			}
		}
		fmt.Println()
	}
}
