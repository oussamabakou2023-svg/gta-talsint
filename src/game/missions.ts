import type { Game } from "./game";
import type { Car } from "./vehicles";
import type { Node } from "./roads";
import { angleDiff, clamp, dist2d, lerp } from "./util";
import { HOME, PITCH } from "./world";

export interface Mission {
  name: string;
  reward: number;
  run: (g: Game, restart: boolean) => Promise<void>;
  clean?: (g: Game) => void;
}

let thief: Car | null = null;

const goTo = async (g: Game, x: number, z: number, objective: string, radius = 5) => {
  g.objective = objective;
  g.target = { x, z };
  await g.until(() => {
    const p = g.playerPos();
    return dist2d(p.x, p.z, x, z) < radius;
  });
  g.target = null;
  g.objective = "";
};

const stopCar = async (g: Game) => {
  if (!g.car) return;
  g.car.speed = 0;
  g.exitCar();
  await g.wait(0.2);
};

/** a standing spot on the pavement in front of a place */
const spot = (g: Game, x: number, z: number) => {
  const s = g.roadside(x, z);
  return { x: s.x - Math.cos(s.h) * 2.6, z: s.z + Math.sin(s.h) * 2.6, h: s.h };
};

const face = (g: Game, x: number, z: number) => {
  g.player.heading = Math.atan2(x - g.px, z - g.pz);
  g.yaw = g.player.heading + 0.35;
};

export const MISSIONS: Mission[] = [
  {
    name: "صباح تالسينت",
    reward: 100,
    async run(g) {
      g.setHour(8);
      g.removeNpcs();
      const home = spot(g, HOME.x, HOME.z);
      await g.teleport(home.x, home.z, home.h);
      const mum = g.npc("woman", home.x + Math.sin(home.h) * 1.8, home.z + Math.cos(home.h) * 1.8);
      face(g, mum.root.position.x, mum.root.position.z);
      mum.play("talk");
      await g.say("m1a", "m1b", "m1c");
      mum.play("idle");
      const cafe = spot(g, -239, 6);
      const friend = g.npc("man1", cafe.x, cafe.z);
      await goTo(g, cafe.x, cafe.z, "اذهب إلى مقهى الواحة للقاء ياسين (سيارتك الزرقاء بقربك: F)");
      await stopCar(g);
      face(g, cafe.x, cafe.z);
      friend.heading = Math.atan2(g.px - cafe.x, g.pz - cafe.z);
      friend.play("talk");
      await g.say("m2a", "m2b", "m2c");
      friend.play("idle");
    },
  },
  {
    name: "تدريب الأبطال",
    reward: 200,
    async run(g, restart) {
      g.setHour(11);
      g.removeNpcs();
      if (restart) {
        const c = spot(g, -239, 6);
        await g.teleport(c.x, c.z, c.h);
      }
      const coach = g.npc("man2", PITCH.x - 6, PITCH.z + 8, PITCH.x - 8, PITCH.z + 20);
      await goTo(g, PITCH.x - 8, PITCH.z + 11, "قد السيارة إلى ملعب الحي، المدرب حسن ينتظرك", 7);
      await stopCar(g);
      face(g, coach.root.position.x, coach.root.position.z);
      coach.heading = Math.atan2(g.px - coach.root.position.x, g.pz - coach.root.position.z);
      coach.play("talk");
      await g.say("m3a", "m3b");
      coach.play("idle");
      g.football.start("training");
      g.yaw = g.player.heading = Math.PI / 2;
      g.objective = "سجل 3 أهداف في المرمى الأيمن (اضغط Space مطولا للتسديد)";
      g.target = null;
      await g.until(() => {
        if (dist2d(g.px, g.pz, PITCH.x, PITCH.z) > 120) throw "fail";
        return g.football.us >= 3;
      });
      g.objective = "";
      coach.play("cheer");
      await g.wait(2);
      await g.say("m3c");
      g.football.start("free");
    },
    clean(g) {
      g.football.start("free");
    },
  },
  {
    name: "مطاردة في المدينة",
    reward: 300,
    async run(g, restart) {
      g.setHour(14);
      g.removeNpcs();
      if (restart) await g.teleport(PITCH.x - 8, PITCH.z + 14, 0);
      g.football.start("free");
      const kid = g.npc("child", g.px + 2.2, g.pz + 1.2);
      face(g, kid.root.position.x, kid.root.position.z);
      kid.play("talk");
      await g.say("m4a", "m4b");
      g.removeNpcs();

      // Yassine's car is brought to the pitch
      const ride = g.roadside(g.px, g.pz);
      const mine = g.spawnCar("sedan", 0x1f5f9e, ride.x, ride.z, ride.h);
      const start = g.graph.randomRing(ride.x, ride.z, 55, 100) ?? g.graph.nearest(ride.x + 70, ride.z);
      thief = g.spawnCar("hatch", 0xc4161c, start.x, start.z, 0);
      g.parked = g.parked.filter((c) => c !== thief);
      const car = thief;

      let route: Node[] = [];
      let prev = start;
      const newRoute = () => {
        const p = g.playerPos();
        const options = g.graph.nodes.filter((n) => n.main && Math.abs(n.x + 200) < 900 && Math.abs(n.z + 100) < 700 && dist2d(n.x, n.z, car.x, car.z) > 250);
        options.sort((a, b) => dist2d(b.x, b.z, p.x, p.z) - dist2d(a.x, a.z, p.x, p.z));
        const dest = options[Math.floor(Math.random() * Math.max(1, options.length / 4))] ?? g.graph.nearest(0, 0);
        route = g.graph.path(prev, dest).slice(1);
      };
      newRoute();
      g.objective = "اركب سيارتك الزرقاء (F) وأوقف رشيد: اقترب منه أو اصدمه";
      let health = 1;
      let started = false;
      let last = g.time;
      let cooldown = 0;
      await g.until(() => {
        const dt = Math.min(0.05, g.time - last);
        last = g.time;
        const p = g.playerPos();
        const d = dist2d(p.x, p.z, car.x, car.z);
        if (g.car) started = true;
        g.target = { x: car.x, z: car.z };
        if (started) {
          if (!route.length) newRoute();
          const n = route[0];
          if (n) {
            const want = Math.atan2(n.x - car.x, n.z - car.z);
            const diff = angleDiff(car.heading, want);
            const speed = (d > 90 ? 9 : d > 40 ? 14 : 17) * (0.55 + health * 0.45) * (Math.abs(diff) > 0.7 ? 0.55 : 1);
            car.speed = lerp(car.speed, speed, Math.min(1, dt * 2));
            const dn = dist2d(car.x, car.z, n.x, n.z);
            const step = Math.min(dn, car.speed * dt);
            car.x += Math.sin(want) * step;
            car.z += Math.cos(want) * step;
            car.heading += diff * Math.min(1, dt * 9);
            car.steer = clamp(-diff, -1, 1);
            if (dn < 2) {
              prev = n;
              route.shift();
            }
          }
        }
        car.sync(dt, g.world, g.time, false);
        if (g.car && d < 2.6 && d > 0.01) {
          g.car.x += ((g.car.x - car.x) / d) * (2.6 - d);
          g.car.z += ((g.car.z - car.z) / d) * (2.6 - d);
          g.car.speed *= 0.93;
        }
        cooldown -= dt;
        if (g.car && d < 3.3 && cooldown <= 0) {
          health -= 0.26;
          cooldown = 0.9;
          g.audio.play("crash", 0.8);
        } else if (g.car && d < 11) health -= dt * 0.1;
        g.timerText = started ? `سيارة رشيد ${Math.max(0, Math.round(health * 100))}%` : "";
        if (started && d > 420) throw "fail";
        return health <= 0;
      });
      g.timerText = "";
      g.target = null;
      g.objective = "";
      car.speed = 0;
      mine.speed = 0;
      await stopCar(g);
      const rachid = g.npc("man1", car.x + Math.cos(car.heading) * 1.8, car.z - Math.sin(car.heading) * 1.8);
      g.px = rachid.root.position.x + Math.sin(car.heading) * 2.2;
      g.pz = rachid.root.position.z + Math.cos(car.heading) * 2.2;
      face(g, rachid.root.position.x, rachid.root.position.z);
      rachid.heading = Math.atan2(g.px - rachid.root.position.x, g.pz - rachid.root.position.z);
      rachid.play("talk");
      await g.say("m4c", "m4d");
    },
    clean(g) {
      if (thief) {
        g.removeCar(thief);
        thief = null;
      }
    },
  },
  {
    name: "موعد مع الكشاف",
    reward: 300,
    async run(g, restart) {
      g.setHour(16.5);
      g.removeNpcs();
      if (thief) {
        g.removeCar(thief);
        thief = null;
      }
      if (restart) {
        const s = g.roadside(PITCH.x, PITCH.z);
        await g.teleport(s.x + 2, s.z + 2, s.h);
        g.spawnCar("sedan", 0x1f5f9e, s.x, s.z, s.h);
      }
      await g.say("m5a");
      const hotel = spot(g, -402, 48);
      const scout = g.npc("man2", hotel.x, hotel.z);
      const p = g.playerPos();
      let left = Math.round(dist2d(p.x, p.z, hotel.x, hotel.z) / 7) + 40;
      let last = g.time;
      g.target = hotel;
      g.objective = "أسرع إلى أوطيل روليه تالسينت قبل أن يغادر السي كريم";
      await g.until(() => {
        left -= g.time - last;
        last = g.time;
        g.timerText = `${Math.floor(left / 60)}:${String(Math.max(0, Math.floor(left % 60))).padStart(2, "0")}`;
        if (left <= 0) throw "fail";
        const q = g.playerPos();
        return dist2d(q.x, q.z, hotel.x, hotel.z) < 7;
      });
      g.timerText = "";
      g.target = null;
      g.objective = "";
      await stopCar(g);
      face(g, hotel.x, hotel.z);
      scout.heading = Math.atan2(g.px - hotel.x, g.pz - hotel.z);
      scout.play("talk");
      await g.say("m5b", "m5c", "m5d");
    },
  },
  {
    name: "نهائي تالسينت",
    reward: 1000,
    async run(g, restart) {
      g.setHour(18.6);
      g.removeNpcs();
      if (restart) {
        const s = g.roadside(-402, 48);
        await g.teleport(s.x + 2, s.z + 2, s.h);
        g.spawnCar("sedan", 0x1f5f9e, s.x, s.z, s.h);
      }
      const fans = () => {
        const ids = ["man1", "woman", "child", "man2", "woman", "man1", "child", "police"] as const;
        ids.forEach((id, i) => g.npc(id, PITCH.x - 14 + i * 4, PITCH.z - PITCH.hz - 4.6, PITCH.x - 14 + i * 4, PITCH.z).play(i % 3 ? "idle" : "cheer"));
      };
      fans();
      const coach = g.npc("man2", PITCH.x - 6, PITCH.z + 8, PITCH.x - 8, PITCH.z + 20);
      await goTo(g, PITCH.x - 8, PITCH.z + 11, "توجه إلى الملعب: حان وقت النهائي", 8);
      await stopCar(g);
      g.setHour(19.4);
      face(g, coach.root.position.x, coach.root.position.z);
      coach.heading = Math.atan2(g.px - coach.root.position.x, g.pz - coach.root.position.z);
      coach.play("talk");
      await g.say("m6a", "m6b");
      coach.play("idle");
      g.px = PITCH.x - 3;
      g.pz = PITCH.z;
      g.yaw = g.player.heading = Math.PI / 2;
      g.football.start("match");
      g.objective = "سجل 3 أهداف قبل فريق منير (المرمى الأيمن)";
      await g.until(() => {
        if (g.football.them >= 3 || dist2d(g.px, g.pz, PITCH.x, PITCH.z) > 120) throw "fail";
        return g.football.us >= 3;
      });
      g.objective = "";
      g.fireworksUntil = Number.MAX_SAFE_INTEGER;
      await g.wait(2.5);
      g.football.start("free");
      g.removeNpcs();
      fans();
      g.npcs.forEach((n) => n.play("cheer"));
      const scout = g.npc("man2", g.px + 2.5, g.pz);
      const mum = g.npc("woman", g.px + 1.8, g.pz + 2);
      face(g, scout.root.position.x, scout.root.position.z);
      g.audio.play("cheer", 1);
      scout.play("talk");
      await g.say("win1");
      scout.play("cheer");
      mum.play("talk");
      await g.say("win2");
      mum.play("idle");
      g.player.play("cheer");
      await g.say("win3");
      g.flash("بطل تالسينت", "أنهيت قصة أسامة باكو • التجول الحر مفتوح الآن", "pass", 7);
      await g.wait(7);
      g.fireworksUntil = 0;
    },
    clean(g) {
      g.football.start("free");
    },
  },
];
