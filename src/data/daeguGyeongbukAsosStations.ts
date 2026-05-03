export interface AsosStation {
  stn: string;
  name: string;
  region: string;
}

export const daeguGyeongbukAsosStations: AsosStation[] = [
  { stn: "115", name: "울릉도", region: "경북" },
  { stn: "130", name: "울진", region: "경북" },
  { stn: "272", name: "영주", region: "경북" }, // 272 is Yeongju ASOS
  { stn: "136", name: "안동", region: "경북" },
  { stn: "137", name: "상주", region: "경북" }, // 137 is Sangju ASOS
  { stn: "138", name: "포항", region: "경북" },
  { stn: "143", name: "대구", region: "대구" },
  { stn: "271", name: "봉화", region: "경북" },
  { stn: "273", name: "문경", region: "경북" },
  { stn: "276", name: "청송", region: "경북" },
  { stn: "277", name: "영덕", region: "경북" },
  { stn: "278", name: "의성", region: "경북" },
  { stn: "279", name: "구미", region: "경북" },
  { stn: "281", name: "영천", region: "경북" },
  { stn: "283", name: "경주", region: "경북" }
];
