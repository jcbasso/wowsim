//go:build with_db

package main

import (
	"github.com/wowsims/forever/sim/core"
	"github.com/wowsims/forever/sim/core/proto"
)

func finalStats(r *proto.RaidSimRequest) map[string]float64 {
	res := core.ComputeStats(&proto.ComputeStatsRequest{Raid: r.Raid, Encounter: r.Encounter})
	o := map[string]float64{}
	if res.ErrorResult != "" || res.RaidStats == nil {
		return o
	}
	f := res.RaidStats.Parties[0].Players[0].FinalStats
	for i, v := range f.Stats {
		if v != 0 {
			o[proto.Stat(i).String()[4:]] = v
		}
	}
	for i, v := range f.PseudoStats {
		if v != 0 {
			o[proto.PseudoStat(i).String()[10:]] = v
		}
	}
	return o
}
