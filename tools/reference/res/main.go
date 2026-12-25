// res: resource gains per fight of each RaidSimRequest file given (1,000 fights).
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
		b, _ := os.ReadFile(f)
		r := &proto.RaidSimRequest{}
		if err := protojson.Unmarshal(b, r); err != nil {
			panic(err)
		}
		r.SimOptions = &proto.SimOptions{Iterations: 1000, RandomSeed: 101}
		m := core.RunRaidSim(r).RaidMetrics.Parties[0].Players[0]
		fmt.Println("==", f, m.Dps.Avg)
		for _, x := range m.Resources {
			fmt.Printf("  %v %v events %.1f gain %.0f actual %.0f\n", x.Type, x.Id, float64(x.Events)/1000, x.Gain/1000, x.ActualGain/1000)
		}
		for _, a := range m.Auras {
			if a.UptimeSecondsAvg > 0.5 {
				fmt.Printf("  aura %v up %.1f procs %.1f\n", a.Id, a.UptimeSecondsAvg, a.ProcsAvg)
			}
		}
	}
}
