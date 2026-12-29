import SwiftUI

/// A circle's day as one image, with the share sheet. The card is drawn here from
/// the photos of the day, because the server does not process images.
struct DayCardView: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.displayScale) private var displayScale

    let circleId: String
    let date: Date

    @State private var image: UIImage?
    @State private var loading: Bool = true
    @State private var error: String?

    var body: some View {
        ZStack {
            EatoColor.background.ignoresSafeArea()
            VStack(spacing: 16) {
                if loading {
                    ProgressView().tint(EatoColor.terracotta)
                    Text("Composing your day card…")
                        .font(.system(size: 13, weight: .medium, design: .rounded))
                        .foregroundStyle(EatoColor.textSecondary)
                } else if let image {
                    let card = Image(uiImage: image)
                    ScrollView {
                        card.resizable().scaledToFit()
                            .clipShape(.rect(cornerRadius: 20))
                            .padding(.horizontal, 20)
                    }
                    ShareLink(item: card, preview: SharePreview("Day card", image: card)) {
                        Label("Share day card", systemImage: "square.and.arrow.up")
                            .font(.system(size: 14, weight: .heavy, design: .rounded))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 24)
                            .padding(.vertical, 14)
                            .background(EatoColor.terracotta, in: Capsule())
                    }
                    .buttonStyle(.plain)
                } else {
                    VStack(spacing: 8) {
                        Text("No day card yet")
                            .font(.system(size: 16, weight: .heavy, design: .rounded))
                            .foregroundStyle(EatoColor.textPrimary)
                        Text(error ?? "Once your circle has logged at least one moment, your day card will appear here.")
                            .font(.system(size: 13, weight: .medium, design: .rounded))
                            .foregroundStyle(EatoColor.textSecondary)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 32)
                    }
                }
            }
            .padding(.vertical, 30)
        }
        .navigationTitle("Day card")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        let dateStr = f.string(from: date)
        do {
            guard let card = try await session.api.send(MealMomentAPI.dayCard(circleId: circleId, date: dateStr)) else { return }
            let photos = await Self.loadPhotos(of: card)
            let renderer = ImageRenderer(content: DayCardCanvas(card: card, date: date, photos: photos))
            renderer.scale = displayScale
            image = renderer.uiImage
        } catch let apiError as APIError {
            error = apiError.errorDescription
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// ImageRenderer draws once and does not wait for AsyncImage, so the photos come first.
    private static func loadPhotos(of card: DayCardDTO) async -> [String: UIImage] {
        let addresses = Set(card.moments.flatMap(\.entries).compactMap(\.photoUrl))
        return await withTaskGroup(of: (String, Data?).self) { group in
            for address in addresses {
                guard let url = URL(string: address) else { continue }
                group.addTask { (address, try? await URLSession.shared.data(from: url).0) }
            }
            var photos: [String: UIImage] = [:]
            for await (address, data) in group {
                photos[address] = data.flatMap(UIImage.init(data:))
            }
            return photos
        }
    }
}

private struct DayCardCanvas: View {
    let card: DayCardDTO
    let date: Date
    let photos: [String: UIImage]

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 4) {
                Text("\(card.emoji) \(card.name)")
                    .font(.system(size: 26, weight: .heavy, design: .rounded))
                    .foregroundStyle(EatoColor.textPrimary)
                Text(date.formatted(date: .complete, time: .omitted))
                    .font(.system(size: 13, weight: .medium, design: .rounded))
                    .foregroundStyle(EatoColor.textSecondary)
            }
            ForEach(card.moments) { moment in
                VStack(alignment: .leading, spacing: 8) {
                    Text(moment.label)
                        .font(.system(size: 15, weight: .heavy, design: .rounded))
                        .foregroundStyle(EatoColor.textPrimary)
                    HStack(spacing: 6) {
                        ForEach(moment.entries.filter { $0.foodEntryId != nil }) { entry in
                            tile(entry)
                        }
                    }
                    .frame(height: 150)
                    .clipShape(.rect(cornerRadius: 14))
                }
            }
        }
        .padding(20)
        .frame(width: 360)
        .background(EatoColor.background)
    }

    private func tile(_ entry: MomentEntrySlotDTO) -> some View {
        EatoColor.surfaceWarm
            .overlay {
                if let photo = entry.photoUrl.flatMap({ photos[$0] }) {
                    Image(uiImage: photo).resizable().scaledToFill()
                } else {
                    Image(systemName: "fork.knife")
                        .font(.system(size: 20, weight: .heavy))
                        .foregroundStyle(EatoColor.terracotta.opacity(0.4))
                }
            }
            .overlay(alignment: .bottomLeading) {
                Text(entry.userName ?? "Friend")
                    .font(.system(size: 11, weight: .heavy, design: .rounded))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(.black.opacity(0.45), in: Capsule())
                    .padding(6)
            }
            .clipped()
    }
}
