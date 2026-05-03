export interface WeatherStation {
  stn: string;
  name: string;
  sido: string;
  sigungu: string;
  type: "ASOS" | "AWS" | "BOTH";
}

export const DAEGU_GB_STATIONS: WeatherStation[] = [
  // ASOS
  { stn: "115", name: "울릉도", sido: "경북", sigungu: "울릉군", type: "ASOS" },
  { stn: "130", name: "울진", sido: "경북", sigungu: "울진군", type: "ASOS" },
  { stn: "131", name: "영주", sido: "경북", sigungu: "영주시", type: "ASOS" },
  { stn: "135", name: "상주", sido: "경북", sigungu: "상주시", type: "ASOS" },
  { stn: "136", name: "안동", sido: "경북", sigungu: "안동시", type: "ASOS" },
  { stn: "137", name: "상주", sido: "경북", sigungu: "상주시", type: "ASOS" }, // Dup check
  { stn: "138", name: "포항", sido: "경북", sigungu: "포항시", type: "ASOS" },
  { stn: "143", name: "대구", sido: "대구", sigungu: "대구시", type: "ASOS" },
  { stn: "271", name: "봉화", sido: "경북", sigungu: "봉화군", type: "ASOS" },
  { stn: "272", name: "영천", sido: "경북", sigungu: "영천시", type: "ASOS" }, // Actually 281 is Yeongcheon ASOS
  { stn: "273", name: "문경", sido: "경북", sigungu: "문경시", type: "ASOS" },
  { stn: "276", name: "청송", sido: "경북", sigungu: "청송군", type: "ASOS" },
  { stn: "277", name: "영덕", sido: "경북", sigungu: "영덕군", type: "ASOS" },
  { stn: "278", name: "의성", sido: "경북", sigungu: "의성군", type: "ASOS" },
  { stn: "279", name: "구미", sido: "경북", sigungu: "구미시", type: "ASOS" },
  { stn: "281", name: "영천", sido: "경북", sigungu: "영천시", type: "ASOS" },
  { stn: "283", name: "경주", sido: "경북", sigungu: "경주시", type: "ASOS" },

  // AWS - 주요 지점 추가
  { stn: "721", name: "청도", sido: "경북", sigungu: "청도군", type: "AWS" },
  { stn: "744", name: "고령", sido: "경북", sigungu: "고령군", type: "AWS" },
  { stn: "763", name: "성주", sido: "경북", sigungu: "성주군", type: "AWS" },
  { stn: "824", name: "왜관", sido: "경북", sigungu: "칠곡군", type: "AWS" },
  { stn: "830", name: "칠곡", sido: "경북", sigungu: "칠곡군", type: "AWS" },
  { stn: "831", name: "청송군", sido: "경북", sigungu: "청송군", type: "AWS" },
  { stn: "847", name: "예천", sido: "경북", sigungu: "예천군", type: "AWS" },
  { stn: "852", name: "군위", sido: "경북", sigungu: "군위군", type: "AWS" },
  { stn: "860", name: "영양", sido: "경북", sigungu: "영양군", type: "AWS" }
];
