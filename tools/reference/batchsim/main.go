// batchsim <reqdir> <iterations> < jobs.jsonl > results.jsonl
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"sync"

	"github.com/wowsims/forever/sim"
	"github.com/wowsims/forever/sim/core"
	"github.com/wowsims/forever/sim/core/proto"
	"google.golang.org/protobuf/encoding/protojson"
	gp "google.golang.org/protobuf/proto"
)

type job struct {
	Id     string             `json:"id"`
	Req    string             `json:"req"`
	Items  map[string][2]int32 `json:"items"` // slot -> item, enchant
	Gear   [][2]int32         `json:"gear"`  // whole set
	Stats  map[string]float64 `json:"stats"`
	Pseudo map[string]float64 `json:"pseudo"`
	Iters  int32              `json:"iters"`
	Detail bool               `json:"detail"`
	Player json.RawMessage    `json:"player"` // merged into the player
	Seed   int64              `json:"seed"`
}

func main() {
	sim.RegisterAll()
	dir := os.Args[1]
	iters, _ := strconv.Atoi(os.Args[2])
	reqs := map[string]*proto.RaidSimRequest{}
	var mu sync.Mutex
	load := func(name string) *proto.RaidSimRequest {
		mu.Lock()
		defer mu.Unlock()
		if r, ok := reqs[name]; ok {
			return gp.Clone(r).(*proto.RaidSimRequest)
		}
		data, err := os.ReadFile(dir + "/" + name + ".json")
		if err != nil {
			panic(err)
		}
		r := &proto.RaidSimRequest{}
		if err := protojson.Unmarshal(data, r); err != nil {
			panic(err)
		}
		reqs[name] = r
		return gp.Clone(r).(*proto.RaidSimRequest)
	}
	jobs := make(chan job)
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs {
				r := load(j.Req)
				p := r.Raid.Parties[0].Players[0]
				if j.Player != nil {
					if err := (protojson.UnmarshalOptions{}).Unmarshal(j.Player, &proto.Player{}); err != nil {
						panic(err)
					}
					q := &proto.Player{}
					protojson.Unmarshal(j.Player, q)
					gp.Merge(p, q)
				}
				if j.Gear != nil {
					p.Equipment = &proto.EquipmentSpec{}
					for _, g := range j.Gear {
						p.Equipment.Items = append(p.Equipment.Items, &proto.ItemSpec{Id: g[0], Enchant: g[1]})
					}
				}
				for len(p.Equipment.Items) < 17 {
					p.Equipment.Items = append(p.Equipment.Items, &proto.ItemSpec{})
				}
				for s, it := range j.Items {
					i, _ := strconv.Atoi(s)
					p.Equipment.Items[i] = &proto.ItemSpec{Id: it[0], Enchant: it[1]}
				}
				if j.Stats != nil || j.Pseudo != nil {
					b := &proto.UnitStats{ApiVersion: core.GetCurrentProtoVersion(), Stats: make([]float64, 38), PseudoStats: make([]float64, 46)}
					for s, v := range j.Stats {
						b.Stats[proto.Stat_value["Stat"+s]] = v
					}
					for s, v := range j.Pseudo {
						b.PseudoStats[proto.PseudoStat_value["PseudoStat"+s]] = v
					}
					p.BonusStats = b
				}
				n := int32(iters)
				if j.Iters > 0 {
					n = j.Iters
				}
				seed := int64(101)
				if j.Seed != 0 {
					seed = j.Seed
				}
				r.SimOptions = &proto.SimOptions{Iterations: n, RandomSeed: seed}
				res := core.RunRaidSim(r)
				o := map[string]any{"id": j.Id}
				if res.Error != nil {
					o["error"] = res.Error.Message
				} else {
					m := res.RaidMetrics.Parties[0].Players[0]
					o["dps"], o["sd"], o["n"], o["tps"] = m.Dps.Avg, m.Dps.Stdev, n, m.Threat.Avg
					o["dtps"], o["dtpssd"], o["hps"], o["hpssd"], o["death"] = m.Dtps.Avg, m.Dtps.Stdev, m.Hps.Avg, m.Hps.Stdev, m.ChanceOfDeath
					if j.Detail {
						o["stats"] = finalStats(r)
					}
					if j.Detail && res.EncounterMetrics != nil && len(res.EncounterMetrics.Targets) > 0 {
						boss := map[string]map[string]float64{}
						for _, a := range res.EncounterMetrics.Targets[0].Actions {
							x := map[string]float64{}
							for _, t := range a.Targets {
								x["damage"] += t.Damage / float64(n)
								x["hits"] += float64(t.Hits) / float64(n)
								x["crits"] += float64(t.Crits) / float64(n)
								x["crushes"] += float64(t.Crushes) / float64(n)
								x["misses"] += float64(t.Misses) / float64(n)
								x["dodges"] += float64(t.Dodges) / float64(n)
								x["parries"] += float64(t.Parries) / float64(n)
								x["blocks"] += float64(t.Blocks) / float64(n)
							}
							boss[a.Id.String()] = x
						}
						o["boss"] = boss
					}
					if j.Detail {
						acts := map[string]map[string]float64{}
						add := func(prefix string, as []*proto.ActionMetrics) {
							for _, a := range as {
								name := prefix + a.Id.String()
								x := map[string]float64{}
								for _, t := range a.Targets {
									x["casts"] += float64(t.Casts) / float64(n)
									x["dps"] += t.Damage / float64(n) / 180
									x["hits"] += float64(t.Hits) / float64(n)
									x["crits"] += float64(t.Crits) / float64(n)
									x["miss"] += float64(t.Misses+t.Dodges+t.Parries) / float64(n)
									x["ticks"] += float64(t.Ticks) / float64(n)
									x["heal"] += t.Healing / float64(n)
									x["critticks"] += float64(t.CritTicks) / float64(n)
									x["glance"] += float64(t.Glances) / float64(n)
								}
								acts[name] = x
							}
						}
						add("", m.Actions)
						for _, pet := range m.Pets {
							add("pet "+pet.Name+" ", pet.Actions)
						}
						o["actions"] = acts
						au := map[string]float64{}
						for _, a := range m.Auras {
							if a.UptimeSecondsAvg > 0 {
								au[a.Id.String()] = a.UptimeSecondsAvg / 180
							}
						}
						o["auras"] = au
					}
				}
				data, _ := json.Marshal(o)
				mu.Lock()
				out.Write(append(data, '\n'))
				mu.Unlock()
			}
		}()
	}
	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 1<<20), 1<<24)
	for sc.Scan() {
		if len(sc.Bytes()) == 0 {
			continue
		}
		var j job
		if err := json.Unmarshal(sc.Bytes(), &j); err != nil {
			panic(fmt.Sprint(err, sc.Text()))
		}
		jobs <- j
	}
	close(jobs)
	wg.Wait()
}
